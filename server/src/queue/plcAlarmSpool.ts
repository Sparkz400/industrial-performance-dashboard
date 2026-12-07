import { DatabaseSync } from "node:sqlite";
import { mkdirSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import type { plcAlarmEvents } from "../database/schema.js";
import { refusedRecord } from "./refusedRecord.js";

type Alarm = typeof plcAlarmEvents.$inferInsert;

/** Keep received transitions until PostgreSQL confirms their idempotent insert. */
export class PlcAlarmSpool {
  private database: DatabaseSync;

  constructor(
    private filename: string,
    private limits: { maxEntries: number; minFreeBytes: number },
  ) {
    mkdirSync(dirname(filename), { recursive: true });
    this.database = new DatabaseSync(filename);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY, machine_id INTEGER NOT NULL,
        event_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(machine_id,event_id)
      );
      CREATE TABLE IF NOT EXISTS quarantine (
        sequence INTEGER PRIMARY KEY, machine_id INTEGER NOT NULL, event_id TEXT NOT NULL,
        payload TEXT NOT NULL, reason TEXT NOT NULL, quarantined_at TEXT NOT NULL
      );
    `);
  }

  count(machineId?: number): number {
    const row =
      machineId == null
        ? this.database.prepare("SELECT count(*) n FROM events").get()
        : this.database
            .prepare("SELECT count(*) n FROM events WHERE machine_id=?")
            .get(machineId);
    return Number(row!.n);
  }

  quarantined(machineId?: number): number {
    const row =
      machineId == null
        ? this.database.prepare("SELECT count(*) n FROM quarantine").get()
        : this.database
            .prepare("SELECT count(*) n FROM quarantine WHERE machine_id=?")
            .get(machineId);
    return Number(row!.n);
  }

  enqueue(row: Alarm): void {
    if (
      this.database
        .prepare(
          "SELECT 1 FROM events WHERE machine_id=?1 AND event_id=?2 UNION ALL SELECT 1 FROM quarantine WHERE machine_id=?1 AND event_id=?2",
        )
        .get(row.machineId, row.eventId)
    )
      return;
    const disk = statfsSync(dirname(this.filename));
    if (
      this.count() >= this.limits.maxEntries ||
      disk.bavail * disk.bsize < this.limits.minFreeBytes
    )
      throw new Error(
        "PLC alarm spool capacity exhausted; unreceived transitions are unknown",
      );
    this.database
      .prepare(
        "INSERT OR IGNORE INTO events(machine_id,event_id,payload) VALUES(?,?,?)",
      )
      .run(
        row.machineId,
        row.eventId,
        JSON.stringify({ ...row, receivedAt: row.receivedAt ?? new Date() }),
      );
  }

  async flush(store: (rows: Alarm[]) => Promise<unknown>): Promise<void> {
    const entries = this.database
      .prepare(
        "SELECT sequence,payload FROM events ORDER BY sequence LIMIT 100",
      )
      .all();
    if (!entries.length) return;
    const rows = entries.map(({ payload }) => {
      const row = JSON.parse(String(payload));
      return {
        ...row,
        eventTime: new Date(row.eventTime),
        receiveTime: row.receiveTime ? new Date(row.receiveTime) : null,
        receivedAt: new Date(row.receivedAt),
      } as Alarm;
    });
    try {
      await store(rows);
    } catch (error) {
      if (!refusedRecord(error)) throw error;
      // One transition PostgreSQL refuses must not block every later one; it stays on disk.
      for (const [index, row] of rows.entries()) {
        try {
          await store([row]);
        } catch (rowError) {
          if (!refusedRecord(rowError)) throw rowError;
          this.quarantine(
            Number(entries[index].sequence),
            String((rowError as { cause?: Error }).cause?.message ?? rowError),
          );
        }
      }
    }
    this.database
      .prepare("DELETE FROM events WHERE sequence <= ?")
      .run(entries.at(-1)!.sequence);
  }

  private quarantine(sequence: number, reason: string): void {
    this.database.exec("BEGIN");
    try {
      this.database
        .prepare(
          "INSERT OR IGNORE INTO quarantine(sequence,machine_id,event_id,payload,reason,quarantined_at) SELECT sequence,machine_id,event_id,payload,?,? FROM events WHERE sequence=?",
        )
        .run(reason.slice(0, 500), new Date().toISOString(), sequence);
      this.database
        .prepare("DELETE FROM events WHERE sequence=?")
        .run(sequence);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.database.close();
  }
}
