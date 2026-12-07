import { oeeRepository } from "../repositories/oeeRepository.js";
import {
  counterDeltas,
  stateTimeline,
  type ShiftSample,
} from "./shiftCalculation.js";
import { localInstant } from "./productionCalendar.js";
import { NotFoundError, ValidationError } from "../utils/errors.js";
import logger from "../utils/logger.js";
import type { OeeConfigRow } from "../database/schema.js";
import type { ProductionProfile } from "@performance-dashboard/shared";

// --- Types ---

export interface AvailabilityResult {
  availability: number;
  runningTimeMinutes: number;
  plannedStopTimeMinutes: number;
  totalTimeMinutes: number;
  unknownTimeMinutes: number;
  /** False when any time is unknown or nothing was scheduled (all planned stop). */
  dataComplete: boolean;
}

export interface PerformanceResult {
  performance: number;
  totalCount: number;
  dataComplete: boolean;
}

export interface QualityResult {
  quality: number;
  goodCount: number;
  rejectCount: number;
  dataComplete: boolean;
}

export interface OeeResult {
  oee: number;
  availability: AvailabilityResult;
  performance: PerformanceResult;
  quality: QualityResult;
  startDate: string;
  endDate: string;
  dataComplete: boolean;
}

export interface OeeHistoryEntry extends OeeResult {
  bucketStart: string;
  bucketEnd: string;
}

type Granularity = "hour" | "day" | "week";

// --- Helpers ---

function ensureConfig(config: OeeConfigRow | null): OeeConfigRow {
  if (!config) {
    throw new NotFoundError("OEE configuration");
  }
  return config;
}

function asNumberArray(value: unknown): number[] {
  if (Array.isArray(value)) return value.map(Number);
  return [];
}

type CounterPolicy = Pick<
  ProductionProfile,
  "maxGapSeconds" | "counterPolicy" | "counterModulus"
>;

/** Machines without a production profile keep the legacy 60-second, reset-to-zero rules. */
const legacyPolicy: CounterPolicy = {
  maxGapSeconds: 60,
  counterPolicy: "reset-to-zero",
};

async function counterPolicyFor(machineId: number): Promise<CounterPolicy> {
  return (await oeeRepository.getCounterPolicy(machineId)) ?? legacyPolicy;
}

function classifyDataPoints(
  dataPoints: ShiftSample[],
  config: OeeConfigRow,
  maxGapSeconds: number,
  startDate: Date,
  endDate: Date,
) {
  const timeline = stateTimeline(
    dataPoints,
    {
      maxGapSeconds,
      signals: {},
      states: {
        running: asNumberArray(config.runningModeValues),
        planned: asNumberArray(config.plannedStopModeValues),
        idle: asNumberArray(config.idleModeValues),
        fault: asNumberArray(config.unplannedStopModeValues),
      },
    },
    startDate,
    endDate,
  );
  const result = {
    runningMs: 0,
    plannedStopMs: 0,
    unknownMs: 0,
    totalMs: +endDate - +startDate,
  };
  for (const interval of timeline) {
    const duration = Date.parse(interval.end) - Date.parse(interval.start);
    if (interval.state === "running") result.runningMs += duration;
    if (interval.state === "planned") result.plannedStopMs += duration;
    if (interval.state === "unknown") result.unknownMs += duration;
  }
  return result;
}

const wallClock = (instant: Date, timezone: string) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
};

/** Same plant wall-clock time `days` later, so day buckets follow local midnight across DST. */
export function addLocalDays(instant: Date, days: number, timezone: string) {
  const { date, time } = wallClock(instant, timezone);
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  const subMinute = instant.getTime() % 60_000;
  try {
    const local = localInstant(
      next.toISOString().slice(0, 10),
      time,
      timezone,
      "earlier",
    );
    return new Date(local.getTime() + subMinute);
  } catch {
    // The wall time falls in a DST gap on the target day: fall back to elapsed days.
    return new Date(instant.getTime() + days * 86_400_000);
  }
}

async function manualDays(
  machineId: number,
  start: Date,
  end: Date,
  timezone: string,
) {
  // Daily declarations cannot be apportioned to an hour or a partial plant day.
  const first = wallClock(start, timezone),
    last = wallClock(new Date(+end - 1), timezone);
  const midnight = (instant: Date) =>
    instant.getTime() % 60_000 === 0 &&
    wallClock(instant, timezone).time === "00:00";
  if (!midnight(start) || !midnight(end)) return [];
  return oeeRepository.getManualEntries(machineId, first.date, last.date);
}

function validateRange(startDate: Date, endDate: Date) {
  if (
    !Number.isFinite(startDate.getTime()) ||
    !Number.isFinite(endDate.getTime()) ||
    endDate <= startDate
  ) {
    throw new ValidationError("endDate must be after startDate");
  }
}

function generateBuckets(
  startDate: Date,
  endDate: Date,
  granularity: Granularity,
  timezone: string,
): { start: Date; end: Date }[] {
  const buckets: { start: Date; end: Date }[] = [];
  let current = new Date(startDate);

  while (current < endDate) {
    const bucketStart = new Date(current);
    let bucketEnd: Date;

    switch (granularity) {
      case "hour":
        bucketEnd = new Date(current.getTime() + 60 * 60 * 1000);
        break;
      case "day":
        bucketEnd = addLocalDays(current, 1, timezone);
        break;
      case "week":
        bucketEnd = addLocalDays(current, 7, timezone);
        break;
    }

    // Clamp to endDate
    if (bucketEnd > endDate) {
      bucketEnd = new Date(endDate);
    }

    buckets.push({ start: bucketStart, end: bucketEnd });
    current = bucketEnd;
  }

  return buckets;
}

// --- Service ---

export const oeeCalculationService = {
  async calculateAvailability(
    machineId: number,
    startDate: Date,
    endDate: Date,
  ): Promise<AvailabilityResult> {
    validateRange(startDate, endDate);
    const config = ensureConfig(await oeeRepository.getConfig(machineId));

    const dataPoints = await oeeRepository.getOperationModeData(
      machineId,
      startDate,
      endDate,
    );

    const { runningMs, plannedStopMs, totalMs, unknownMs } = classifyDataPoints(
      dataPoints,
      config,
      (await counterPolicyFor(machineId)).maxGapSeconds,
      startDate,
      endDate,
    );

    const scheduledMs = totalMs - plannedStopMs;
    const availability = scheduledMs > 0 ? runningMs / scheduledMs : 0;

    return {
      availability: Math.min(1, Math.max(0, availability)),
      runningTimeMinutes: runningMs / 60_000,
      plannedStopTimeMinutes: plannedStopMs / 60_000,
      totalTimeMinutes: totalMs / 60_000,
      unknownTimeMinutes: unknownMs / 60_000,
      // An all-planned window has no availability; 0 stays only for chart compatibility.
      dataComplete: unknownMs === 0 && scheduledMs > 0,
    };
  },

  async calculatePerformance(
    machineId: number,
    startDate: Date,
    endDate: Date,
    runningTimeMinutes?: number,
  ): Promise<PerformanceResult> {
    validateRange(startDate, endDate);
    const config = ensureConfig(await oeeRepository.getConfig(machineId));

    let totalCount = 0;
    let dataComplete = false;

    // Try to get count from OPC-UA data first
    if (config.productionCountNodeKey) {
      const policy = await counterPolicyFor(machineId);
      const countData = await oeeRepository.getNodeData(
        config.productionCountNodeKey,
        machineId,
        startDate,
        endDate,
      );
      const measured = counterDeltas(countData, policy, 1, startDate, endDate);
      totalCount = measured.count ?? 0;
      dataComplete = measured.complete;
    } else if (config.manualEntryEnabled) {
      const entries = await manualDays(
        machineId,
        startDate,
        endDate,
        await oeeRepository.getTimezone(machineId),
      );
      totalCount = entries.reduce(
        (sum: number, e: { productionCount: number | null }) =>
          sum + (e.productionCount ?? 0),
        0,
      );
      // Daily declarations are provisional, not measured coverage.
    }

    let performance = 0;

    if (config.idealCycleTimeMs && totalCount > 0) {
      // If runningTimeMinutes not provided, calculate it
      let actualRunningMinutes = runningTimeMinutes;
      if (actualRunningMinutes === undefined) {
        const availResult = await this.calculateAvailability(
          machineId,
          startDate,
          endDate,
        );
        actualRunningMinutes = availResult.runningTimeMinutes;
      }

      if (actualRunningMinutes > 0) {
        performance =
          (config.idealCycleTimeMs * totalCount) /
          (actualRunningMinutes * 60_000);
      }
    }

    return {
      performance: Math.min(1, Math.max(0, performance)),
      totalCount,
      // Above 100% means a wrong cycle standard or counter: the capped value is not a measurement.
      dataComplete: dataComplete && performance <= 1,
    };
  },

  async calculateQuality(
    machineId: number,
    startDate: Date,
    endDate: Date,
    measuredTotal?: number,
  ): Promise<QualityResult> {
    validateRange(startDate, endDate);
    const config = ensureConfig(await oeeRepository.getConfig(machineId));

    let goodCount = 0;
    let rejectCount = 0;
    let dataComplete = false;

    if (config.goodCountNodeKey && config.rejectCountNodeKey) {
      // Get counts from OPC-UA data
      const [policy, goodData, rejectData] = await Promise.all([
        counterPolicyFor(machineId),
        oeeRepository.getNodeData(
          config.goodCountNodeKey,
          machineId,
          startDate,
          endDate,
        ),
        oeeRepository.getNodeData(
          config.rejectCountNodeKey,
          machineId,
          startDate,
          endDate,
        ),
      ]);

      const good = counterDeltas(goodData, policy, 1, startDate, endDate);
      const reject = counterDeltas(rejectData, policy, 1, startDate, endDate);
      goodCount = good.count ?? 0;
      rejectCount = reject.count ?? 0;
      dataComplete = good.complete && reject.complete;
    } else if (config.manualEntryEnabled) {
      const entries = await manualDays(
        machineId,
        startDate,
        endDate,
        await oeeRepository.getTimezone(machineId),
      );
      goodCount = entries.reduce(
        (sum: number, e: { goodCount: number | null }) =>
          sum + (e.goodCount ?? 0),
        0,
      );
      rejectCount = entries.reduce(
        (sum: number, e: { rejectCount: number | null }) =>
          sum + (e.rejectCount ?? 0),
        0,
      );
    }

    // Same rule as the shift report: good over the measured total when there is one.
    const totalCount = measuredTotal || goodCount + rejectCount;
    const quality = totalCount > 0 ? goodCount / totalCount : 0;

    return {
      quality: Math.min(1, Math.max(0, quality)),
      goodCount,
      rejectCount,
      dataComplete:
        dataComplete &&
        totalCount > 0 &&
        goodCount + rejectCount === totalCount,
    };
  },

  async calculateOee(
    machineId: number,
    startDate: Date,
    endDate: Date,
  ): Promise<OeeResult> {
    const availability = await this.calculateAvailability(
      machineId,
      startDate,
      endDate,
    );

    const performance = await this.calculatePerformance(
      machineId,
      startDate,
      endDate,
      availability.runningTimeMinutes,
    );

    const quality = await this.calculateQuality(
      machineId,
      startDate,
      endDate,
      performance.dataComplete ? performance.totalCount : undefined,
    );

    const oee =
      availability.availability * performance.performance * quality.quality;

    logger.debug(
      `[OEE] Machine ${machineId}: A=${availability.availability.toFixed(3)} ` +
        `P=${performance.performance.toFixed(3)} Q=${quality.quality.toFixed(3)} ` +
        `OEE=${oee.toFixed(3)}`,
    );

    return {
      oee: Math.min(1, Math.max(0, oee)),
      availability,
      performance,
      quality,
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      dataComplete:
        availability.dataComplete &&
        performance.dataComplete &&
        quality.dataComplete,
    };
  },

  async calculateOeeHistory(
    machineId: number,
    startDate: Date,
    endDate: Date,
    granularity: Granularity,
  ): Promise<OeeHistoryEntry[]> {
    validateRange(startDate, endDate);
    // Each bucket runs several queries in turn; bound the work one request can ask for.
    if (endDate.getTime() - startDate.getTime() > 366 * 86_400_000)
      throw new ValidationError("Choose a range of up to 366 days");
    // Validate config exists before iterating buckets
    ensureConfig(await oeeRepository.getConfig(machineId));

    const buckets = generateBuckets(
      startDate,
      endDate,
      granularity,
      await oeeRepository.getTimezone(machineId),
    );
    if (buckets.length > 2000)
      throw new ValidationError(
        "Choose a shorter range or a coarser granularity (at most 2000 buckets)",
      );
    const results: OeeHistoryEntry[] = [];

    for (const bucket of buckets) {
      const oeeResult = await this.calculateOee(
        machineId,
        bucket.start,
        bucket.end,
      );

      results.push({
        ...oeeResult,
        bucketStart: bucket.start.toISOString(),
        bucketEnd: bucket.end.toISOString(),
      });
    }

    return results;
  },
};
