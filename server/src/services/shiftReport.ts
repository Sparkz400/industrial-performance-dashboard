import { createHash } from "node:crypto";
import { and, eq, desc, asc, gte, inArray, lte } from "drizzle-orm";
import type {
  ProductionProfile,
  DowntimeReason,
  ShiftReport,
} from "@performance-dashboard/shared";
import db from "../database/db.js";
import {
  productionShifts,
  downtimeReasons,
  opcuaData,
  operatorEntries,
  users,
} from "../database/schema.js";
import {
  calculateShift,
  applyProductRuns,
  type TimeWindow,
} from "./shiftCalculation.js";
import { NotFoundError, ValidationError } from "../utils/errors.js";

/**
 * A shift's report from its stored definition and measurements: the whole shift, or one
 * window of it (an hour, a product run). Shared by the production, energy and planning routes.
 */
export async function report(
  id: number,
  range?: {
    start: string;
    end: string;
    job: ShiftReport["job"];
    idealCycleMs: number;
  },
  database: Pick<typeof db, "select"> = db,
  captures?: Parameters<typeof calculateShift>[0][],
): Promise<ShiftReport> {
  const [shift] = await database
    .select()
    .from(productionShifts)
    .where(eq(productionShifts.id, id));
  if (!shift) throw new NotFoundError("Shift");
  const profile = { ...(shift.profile as ProductionProfile) };
  if (range) {
    shift.start = new Date(range.start);
    shift.end = new Date(range.end);
    shift.job = range.job;
    shift.evidence = null;
    profile.idealCycleMs = range.idealCycleMs;
  }
  const samples: Parameters<typeof calculateShift>[0]["samples"] = {};
  const measurementEvidence = new Map<
    string,
    {
      id: number;
      timestamp: Date;
      value: number | null;
      statusCode: string | null;
      correctionRevision: number;
      receivedAt: Date | null;
      signalMetadata: (typeof opcuaData.$inferSelect)["signalMetadata"];
    }
  >();
  for (const signal of Object.values(profile.signals)) {
    const filter = and(
      eq(opcuaData.machineId, shift.machineId),
      eq(opcuaData.nodeKey, signal.nodeKey),
    );
    const projection = {
      id: opcuaData.id,
      correctionRevision: opcuaData.correctionRevision,
      receivedAt: opcuaData.receivedAt,
      timestamp: opcuaData.timestamp,
      value: opcuaData.value,
      statusCode: opcuaData.statusCode,
      signalMetadata: opcuaData.signalMetadata,
      rawValue: opcuaData.rawValue,
      dataType: opcuaData.dataType,
      sourceTimestamp: opcuaData.sourceTimestamp,
      reportedStatusCode: opcuaData.reportedStatusCode,
      sourceClockState: opcuaData.sourceClockState,
    };
    const previous = await database
      .select(projection)
      .from(opcuaData)
      .where(and(filter, lte(opcuaData.timestamp, shift.start)))
      .orderBy(desc(opcuaData.timestamp), desc(opcuaData.id))
      .limit(1);
    const rows = await database
      .select(projection)
      .from(opcuaData)
      .where(
        and(
          filter,
          gte(opcuaData.timestamp, shift.start),
          lte(opcuaData.timestamp, shift.end),
        ),
      )
      .orderBy(asc(opcuaData.timestamp), asc(opcuaData.id))
      .limit(100001);
    if (rows.length > 100000)
      throw new ValidationError(
        "Shift exceeds 100000 samples per signal; use a shorter window",
      );
    const ordered = [...previous, ...rows];
    const unique = new Map<number, (typeof ordered)[number]>();
    for (const row of ordered) {
      unique.set(row.timestamp.getTime(), row);
      measurementEvidence.set(`${row.timestamp.toISOString()}:${row.id}`, {
        id: row.id,
        correctionRevision: row.correctionRevision,
        receivedAt: row.receivedAt,
        timestamp: row.timestamp,
        value: row.value,
        statusCode: row.statusCode,
        signalMetadata: row.signalMetadata,
      });
    }
    samples[signal.nodeKey] = [...unique.values()].map((row) => ({
      ...row,
      recordedValue: row.value,
      value:
        row.signalMetadata?.namespaceUri === signal.namespaceUri &&
        row.signalMetadata.identifier === signal.identifier
          ? row.value
          : null,
    }));
  }
  const reasons = await database
    .select()
    .from(downtimeReasons)
    .where(eq(downtimeReasons.shiftId, id))
    .orderBy(asc(downtimeReasons.id));
  // Declarations describe the whole shift, so product-run windows keep their measured counts.
  const [declared] = range
    ? []
    : await database
        .select()
        .from(operatorEntries)
        .where(
          and(
            eq(operatorEntries.shiftId, id),
            eq(operatorEntries.kind, "quantity"),
            eq(operatorEntries.status, "resolved"),
          ),
        )
        .orderBy(desc(operatorEntries.updatedAt), desc(operatorEntries.id))
        .limit(1);
  // Reviewed state declarations apply to the shift and to each product-run window.
  const manualStates = (
    await database
      .select()
      .from(operatorEntries)
      .where(
        and(
          eq(operatorEntries.shiftId, id),
          eq(operatorEntries.kind, "state"),
          eq(operatorEntries.status, "resolved"),
        ),
      )
      .orderBy(asc(operatorEntries.id))
  ).flatMap((entry) =>
    entry.manualState && entry.intervalStart && entry.intervalEnd
      ? [
          {
            entryId: entry.id,
            start: entry.intervalStart.toISOString(),
            end: entry.intervalEnd.toISOString(),
            state: entry.manualState,
          },
        ]
      : [],
  );
  const input: Parameters<typeof calculateShift>[0] = {
    manualStates,
    asOf: new Date(),
    declaration: declared?.quantity
      ? {
          entryId: declared.id,
          ...declared.quantity,
          reviewedAt: declared.updatedAt.toISOString(),
        }
      : null,
    id: shift.id,
    machineId: shift.machineId,
    name: shift.name,
    timezone: shift.timezone,
    start: shift.start,
    end: shift.end,
    profile,
    job: shift.job as ShiftReport["job"],
    breaks: shift.breaks as TimeWindow[],
    evidence: shift.evidence as ShiftReport["evidence"],
    // The catalog link is metadata; evidence inputs keep their original shape and hashes.
    reasons: reasons.map(({ codeId: _codeId, ...reason }) => ({
      ...reason,
      category: reason.category as DowntimeReason["category"],
      start: reason.start.toISOString(),
      end: reason.end.toISOString(),
      createdAt: reason.createdAt.toISOString(),
    })),
    samples,
  };
  if (captures) {
    const count = [...captures, input].reduce(
      (sum, calculation) =>
        sum +
        Object.values(calculation.samples).reduce(
          (n, rows) => n + rows.length,
          0,
        ),
      0,
    );
    if (count > 100000 || reasons.length > 1000 || manualStates.length > 1000)
      throw new ValidationError(
        "Evidence exceeds 100000 input samples or 1000 declarations/reasons; use a smaller shift",
      );
    captures.push(input);
  }
  const result = calculateShift(input);
  result.planVersion = shift.planVersion;
  if (!range) {
    const open = await database
      .select({ entry: operatorEntries, ownerName: users.username })
      .from(operatorEntries)
      .leftJoin(users, eq(users.id, operatorEntries.ownerId))
      .where(
        and(
          eq(operatorEntries.shiftId, id),
          eq(operatorEntries.status, "open"),
          inArray(operatorEntries.kind, ["note", "action"]),
        ),
      )
      .orderBy(
        desc(eq(operatorEntries.priority, "high")),
        asc(operatorEntries.dueAt),
        asc(operatorEntries.id),
      )
      .limit(50);
    const iso = (value: Date | null) => value?.toISOString() ?? null;
    result.handover = open.map(({ entry, ownerName }) => ({
      id: entry.id,
      kind: entry.kind as "note" | "action",
      text: entry.text,
      priority: entry.priority as "normal" | "high",
      ownerId: entry.ownerId,
      ownerName: ownerName ?? null,
      dueAt: iso(entry.dueAt),
      intervalStart: iso(entry.intervalStart),
      intervalEnd: iso(entry.intervalEnd),
    }));
  }
  const evidenceRows = [...measurementEvidence.values()].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime() || a.id - b.id,
  );
  const received = evidenceRows
    .flatMap((row) => (row.receivedAt ? [row.receivedAt.toISOString()] : []))
    .sort();
  result.measurementEvidence = {
    digest: createHash("sha256")
      .update(JSON.stringify(evidenceRows))
      .digest("hex"),
    samples: evidenceRows.length,
    correctedSamples: evidenceRows.filter((row) => row.correctionRevision > 0)
      .length,
    lateSamples: evidenceRows.filter(
      (row) =>
        row.receivedAt &&
        row.receivedAt.getTime() - row.timestamp.getTime() > 300_000,
    ).length,
    latestReceivedAt: received.at(-1) ?? null,
  };
  if (!range && shift.runs.length) {
    result.runs = [];
    for (const plan of shift.runs)
      result.runs.push({
        plan,
        report: await report(
          id,
          {
            ...plan,
            job: {
              reference: plan.reference,
              product: plan.product,
              target: plan.target,
            },
          },
          database,
          captures,
        ),
      });
    applyProductRuns(result);
  }
  return result;
}
