import { describe, expect, it, vi } from "vitest";

const limiter = vi.fn((_req, _res, next: () => void) => next());
vi.mock("../../middleware/security.js", () => ({
  signatureRateLimit: limiter,
}));
vi.mock("../../services/complianceService.js", () => ({
  complianceService: {
    verifyElectronicSignature: vi.fn(async () => ({ verified: false })),
  },
}));

const { optionalComplianceFields } =
  await import("../../middleware/complianceMiddleware.js");

async function run(body: Record<string, unknown>) {
  const req = { body, session: { userId: 3 } } as never;
  let error: unknown;
  for (const handler of optionalComplianceFields) {
    let passed = false;
    await handler(req, {} as never, (e?: unknown) => {
      error = e;
      passed = !e;
    });
    if (!passed) break;
  }
  return error;
}

describe("signed saves", () => {
  it("count signature attempts against the signature limit", async () => {
    limiter.mockClear();
    expect(await run({ name: "a" })).toBeUndefined();
    expect(limiter).not.toHaveBeenCalled();
    const error = await run({
      electronicSignature: { password: "guess", meaning: "approved" },
    });
    expect(limiter).toHaveBeenCalledOnce();
    expect(String(error)).toMatch(/incorrect password/);
  });
});
