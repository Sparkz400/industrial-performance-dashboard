import { expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  on: vi.fn(),
}));
vi.mock("../../database/dbConnection.js", () => ({
  default: { pool: { connect: async () => client } },
}));

import {
  acquireCollectorLock,
  currentLease,
  holdsCollectorLock,
} from "../../services/collectorLock.js";

it("frees the lock when its lease cannot be recorded", async () => {
  client.query
    .mockResolvedValueOnce({ rows: [{ ok: true }] })
    .mockRejectedValueOnce(new Error("connection reset"));
  await expect(acquireCollectorLock(() => {})).rejects.toThrow(
    "connection reset",
  );
  // Holding the lock without a lease would collect with fencing switched off.
  expect(holdsCollectorLock()).toBe(false);
  expect(currentLease()).toBeUndefined();
  expect(client.release).toHaveBeenCalledWith(true);

  client.query
    .mockResolvedValueOnce({ rows: [{ ok: true }] })
    .mockResolvedValueOnce({ rows: [{ epoch: 3, acquired_at: new Date() }] });
  await expect(acquireCollectorLock(() => {})).resolves.toBe(true);
  expect(currentLease()?.epoch).toBe(3);
});
