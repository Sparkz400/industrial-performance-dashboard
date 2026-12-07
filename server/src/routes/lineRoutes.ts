import { Router } from "express";
import Joi from "joi";
import manager from "../database/dbConnection.js";
import { asyncHandler } from "../middleware/errorHandler.js";
import { accessScope, assertMachine } from "../services/accessScope.js";
import { requireRole } from "../middleware/auth.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../middleware/validation.js";
import { ValidationError, NotFoundError } from "../utils/errors.js";
import {
  analyzeLine,
  hasCycle,
  type LineConfig,
  type LineSample,
} from "../services/lineAnalysis.js";
import { machineReliability } from "../services/reliability.js";
const router = Router();
router.use(requireRole("admin", "supervisor"));
const id = Joi.object({ id: Joi.number().integer().positive().required() });
const key = Joi.string().trim().min(1).max(200);
router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const scope = accessScope.getStore()!;
    res.json(
      (
        await manager.pool.query(
          `SELECT * FROM production_lines l WHERE $1 OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(l.config->'machines') m
        WHERE NOT ((m->>'machineId')::int = ANY($2::int[]))
      ) ORDER BY id`,
          [scope.role === "admin", scope.machineIds],
        )
      ).rows,
    );
  }),
);
router.post(
  "/",
  validateBody(
    Joi.object({
      name: key.required(),
      maxGapSeconds: Joi.number().min(1).max(300).required(),
      microstopSeconds: Joi.number().min(1).max(300).required(),
      machines: Joi.array()
        .items(
          Joi.object({
            machineId: Joi.number().integer().positive().required(),
            stateKey: key.required(),
            cycleKey: key.allow(null).required(),
            outputKey: key.allow(null).required(),
            states: Joi.object(
              Object.fromEntries(
                ["running", "idle", "fault", "blocked", "starved"].map((s) => [
                  s,
                  Joi.array().items(Joi.number()).max(32).required(),
                ]),
              ),
            ).required(),
          }),
        )
        .min(2)
        .max(30)
        .unique("machineId")
        .required(),
      buffers: Joi.array()
        .items(
          Joi.object({
            from: Joi.number().integer().positive().required(),
            to: Joi.number().integer().positive().required(),
            machineId: Joi.number().integer().positive().required(),
            nodeKey: key.required(),
            capacity: Joi.number().positive().required(),
          }),
        )
        .max(60)
        // The same buffer twice is a mistake (one link may still carry several buffers).
        .unique(
          (a, b) =>
            a.from === b.from &&
            a.to === b.to &&
            a.machineId === b.machineId &&
            a.nodeKey === b.nodeKey,
        )
        .required(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const config = req.body as LineConfig,
      ids = config.machines.map((m) => m.machineId);
    ids.forEach((id) => assertMachine(id));
    for (const m of config.machines) {
      const codes = Object.values(m.states).flat();
      if (new Set(codes).size !== codes.length)
        throw new ValidationError("State codes must be unambiguous");
    }
    if (
      config.buffers.some(
        (b) =>
          b.from === b.to ||
          ![b.from, b.to, b.machineId].every((i) => ids.includes(i)),
      )
    )
      throw new ValidationError(
        "Buffers must link distinct machines in this line",
      );
    if (hasCycle(ids, config.buffers))
      throw new ValidationError("Line relationships must not contain cycles");
    if (
      (
        await manager.pool.query("SELECT id FROM machines WHERE id=ANY($1)", [
          ids,
        ])
      ).rowCount !== ids.length
    )
      throw new ValidationError("Unknown machine");
    res
      .status(201)
      .json(
        (
          await manager.pool.query(
            "INSERT INTO production_lines(config,created_by) VALUES($1,$2) RETURNING *",
            [config, req.session.userId],
          )
        ).rows[0],
      );
  }),
);
// Line reliability: each machine's MTBF/MTTR, and the line's as total running time and
// total fault time over all observed failures.
router.get(
  "/:id/reliability",
  validateParams(id),
  validateQuery(
    Joi.object({
      from: Joi.date().iso().required(),
      to: Joi.date().iso().required(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const line = (
      await manager.pool.query("SELECT * FROM production_lines WHERE id=$1", [
        Number(req.params.id),
      ])
    ).rows[0];
    if (!line) throw new NotFoundError("Line");
    const config = line.config as LineConfig;
    config.machines.forEach((m) => assertMachine(m.machineId));
    const from = new Date(String(req.query.from)),
      to = new Date(String(req.query.to));
    const machines: (Awaited<ReturnType<typeof machineReliability>> & {
      machineId: number;
    })[] = [];
    for (const m of config.machines)
      machines.push({
        machineId: m.machineId,
        ...(await machineReliability(m.machineId, from, to)),
      });
    const sum = (key: "failures" | "runningSeconds" | "faultSeconds") =>
      machines.reduce((total, m) => total + m[key], 0);
    const failures = sum("failures");
    res.json({
      machines,
      line: {
        failures,
        mtbfSeconds: failures ? sum("runningSeconds") / failures : null,
        mttrSeconds: failures ? sum("faultSeconds") / failures : null,
        complete: machines.every((m) => m.complete),
        // A machine without a state signal makes the line's failure count unknown.
        profiled: machines.every((m) => m.profiled),
      },
    });
  }),
);
router.get(
  "/:id/report",
  validateParams(id),
  validateQuery(
    Joi.object({
      start: Joi.string().isoDate().required(),
      end: Joi.string().isoDate().required(),
      target: Joi.number().positive().required(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const start = Date.parse(String(req.query.start)),
      end = Date.parse(String(req.query.end));
    if (end <= start || end - start > 48 * 3600000)
      throw new ValidationError("Choose a positive window of at most 48 hours");
    const line = (
      await manager.pool.query("SELECT * FROM production_lines WHERE id=$1", [
        Number(req.params.id),
      ])
    ).rows[0];
    if (!line) throw new NotFoundError("Line");
    const config = line.config as LineConfig,
      signals = new Map<string, { id: number; key: string }>();
    config.machines.forEach((m) => assertMachine(m.machineId));
    config.buffers.forEach((b) => assertMachine(b.machineId));
    for (const m of config.machines)
      for (const key of [m.stateKey, m.cycleKey, m.outputKey])
        if (key) signals.set(`${m.machineId}:${key}`, { id: m.machineId, key });
    for (const b of config.buffers)
      signals.set(`${b.machineId}:${b.nodeKey}`, {
        id: b.machineId,
        key: b.nodeKey,
      });
    const data: Record<string, LineSample[]> = {};
    let totalRows = 0;
    for (const [identity, s] of signals) {
      const rows = (
        await manager.pool.query(
          "SELECT timestamp,value,status_code FROM opcua_data WHERE machine_id=$1 AND node_key=$2 AND timestamp >= $3 AND timestamp <= $4 ORDER BY timestamp,id LIMIT 100001",
          [
            s.id,
            s.key,
            new Date(start - config.maxGapSeconds * 1000),
            new Date(end),
          ],
        )
      ).rows;
      totalRows += rows.length;
      if (rows.length > 100000 || totalRows > 200000)
        throw new ValidationError(
          "Too many measurements; shorten the report window",
        );
      data[identity] = rows.map((r) => ({
        ...r,
        timestamp: r.timestamp.toISOString(),
      }));
    }
    const samplingMs: Record<string, number | null> = {};
    for (const m of config.machines)
      samplingMs[`${m.machineId}:${m.stateKey}`] =
        (
          await manager.pool.query(
            "SELECT sampling_interval FROM node_mappings WHERE machine_id=$1 AND node_key=$2 LIMIT 1",
            [m.machineId, m.stateKey],
          )
        ).rows[0]?.sampling_interval ?? null;
    res.json({
      lineId: line.id,
      config,
      ...analyzeLine(
        config,
        data,
        start,
        end,
        Number(req.query.target),
        samplingMs,
      ),
    });
  }),
);
export default router;
