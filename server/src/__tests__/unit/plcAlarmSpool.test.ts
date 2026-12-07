import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PlcAlarmSpool } from "../../queue/plcAlarmSpool.js";

it("preserves alarms through failed writes, reopen and uncertain PostgreSQL acknowledgments", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pd-alarm-spool-"));
  const filename = join(directory, "alarms.sqlite");
  const limits = { maxEntries: 2, minFreeBytes: 0 };
  let spool = new PlcAlarmSpool(filename, limits);
  const alarm = {
    machineId: 1,
    eventId: "original",
    eventType: "Alarm",
    eventTime: new Date("2026-10-30T00:00:00Z"),
    severity: 700,
    refresh: false,
  };
  try {
    spool.enqueue(alarm);
    spool.enqueue(alarm);
    expect(spool.count(1)).toBe(1);
    await expect(
      spool.flush(async () => {
        throw new Error("database unavailable");
      }),
    ).rejects.toThrow("unavailable");
    spool.close();
    spool = new PlcAlarmSpool(filename, limits);
    const stored = new Map();
    let receivedAt: Date | undefined;
    await expect(
      spool.flush(async (rows) => {
        receivedAt = rows[0].receivedAt!;
        stored.set(rows[0].eventId, rows[0]);
        throw new Error("acknowledgment lost after commit");
      }),
    ).rejects.toThrow("acknowledgment lost");
    expect(spool.count()).toBe(1);
    await spool.flush(async (rows) => {
      expect(rows[0].receivedAt).toEqual(receivedAt);
      expect(rows[0].eventTime).toEqual(alarm.eventTime);
      stored.set(rows[0].eventId, rows[0]);
    });
    expect(stored.size).toBe(1);
    expect(spool.count()).toBe(0);
    spool.enqueue(alarm);
    spool.enqueue({ ...alarm, eventId: "second" });
    spool.enqueue(alarm);
    expect(() => spool.enqueue({ ...alarm, eventId: "third" })).toThrow(
      "capacity",
    );
    expect(spool.count()).toBe(2);
  } finally {
    spool.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("quarantines a transition PostgreSQL refuses so later ones are stored", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pd-alarm-spool-"));
  const spool = new PlcAlarmSpool(join(directory, "alarms.sqlite"), {
    maxEntries: 10,
    minFreeBytes: 0,
  });
  const alarm = (eventId: string, conditionName: string) => ({
    machineId: 1,
    eventId,
    eventType: "Alarm",
    conditionName,
    eventTime: new Date("2026-10-30T00:00:00Z"),
    severity: 700,
    refresh: false,
  });
  const stored: string[] = [];
  // Like PostgreSQL: a value longer than varchar(500) is refused with 22001.
  const store = async (
    rows: { eventId: string; conditionName?: string | null }[],
  ) => {
    if (rows.some((row) => (row.conditionName ?? "").length > 500))
      throw Object.assign(new Error("value too long"), { code: "22001" });
    stored.push(...rows.map((row) => row.eventId));
  };
  try {
    spool.enqueue(alarm("before", "Overheat"));
    spool.enqueue(alarm("refused", "x".repeat(501)));
    spool.enqueue(alarm("after", "Overheat"));
    await spool.flush(store);
    expect(stored).toEqual(["before", "after"]);
    expect(spool.count()).toBe(0);
    expect(spool.quarantined(1)).toBe(1);
    // A redelivery of the refused event does not queue it again.
    spool.enqueue(alarm("refused", "x".repeat(501)));
    expect(spool.count()).toBe(0);
    // An outage is still retried, never quarantined.
    spool.enqueue(alarm("outage", "Overheat"));
    await expect(
      spool.flush(async () => {
        throw new Error("connection refused");
      }),
    ).rejects.toThrow("refused");
    expect(spool.count()).toBe(1);
  } finally {
    spool.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
