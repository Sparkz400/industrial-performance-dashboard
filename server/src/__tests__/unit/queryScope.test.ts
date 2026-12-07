import { expect, it } from "vitest";
import { EventEmitter } from "node:events";
import pg from "pg";
import {
  bindPoolContext,
  installQueryScope,
} from "../../database/queryScope.js";
import { accessScope } from "../../services/requestScope.js";

/** Remembers the scope set on it, like the PostgreSQL session setting. */
class FakeClient extends EventEmitter {
  _queryable = true;
  private scope: string | null = null;
  connect(callback: (error: Error | null) => void) {
    setImmediate(() => callback(null));
  }
  query(
    text: string,
    values: unknown[],
    callback?: (e: null, r: unknown) => void,
  ) {
    const result = new Promise((resolve) =>
      setTimeout(() => {
        if (text.startsWith("SELECT set_config"))
          this.scope = String(values[0]);
        resolve({ rows: [{ scope: this.scope }] });
      }, 2),
    );
    if (!callback) return result;
    void result.then((value) => callback(null, value));
  }
  end(callback?: () => void) {
    callback?.();
  }
}

it("runs each queued pool query under its own caller's scope", async () => {
  const pool = new pg.Pool({ max: 1, Client: FakeClient as never });
  bindPoolContext(pool);
  pool.on("connect", (client) => installQueryScope(client as pg.PoolClient));
  const scopes = [
    undefined,
    { userId: 2, role: "viewer" as const, machineIds: [7], dashboardIds: [] },
    { userId: 3, role: "operator" as const, machineIds: [8], dashboardIds: [] },
  ];
  // With one connection, the second and third callers wait for the first to release it.
  const seen = await Promise.all(
    scopes.map((scope) => {
      const read = () =>
        pool.query("SELECT scope", []).then((r) => r.rows[0].scope);
      return scope ? accessScope.run(scope, read) : read();
    }),
  );
  expect(seen.map((s) => JSON.parse(s))).toEqual([
    { role: "system" },
    scopes[1],
    scopes[2],
  ]);
});
