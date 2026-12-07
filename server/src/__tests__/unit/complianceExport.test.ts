import { beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.fn();
vi.mock("../../repositories/complianceAuditRepository.js", () => ({
  complianceAuditRepository: { list },
}));
vi.mock("../../database/db.js", () => ({ default: {} }));

const { complianceService } =
  await import("../../services/complianceService.js");

describe("compliance exports", () => {
  beforeEach(() => list.mockReset());

  it("refuse instead of silently dropping entries beyond the limit", async () => {
    list.mockResolvedValue(Array.from({ length: 10001 }, (_, id) => ({ id })));
    await expect(
      complianceService.exportAuditReport({}, "csv"),
    ).rejects.toThrow(/narrow the date range/);
    list.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    const csv = (await complianceService.exportAuditReport(
      {},
      "csv",
    )) as string;
    expect(csv.split("\n")).toHaveLength(3);
    expect(list.mock.calls[1][0].limit).toBeGreaterThan(500);
  });

  it("include the whole end day of a date-only range", async () => {
    list.mockResolvedValue([]);
    await complianceService.exportAuditReport(
      { dateFrom: "2026-12-07", dateTo: "2026-12-07" },
      "csv",
    );
    const filters = list.mock.calls[0][0];
    expect(filters.dateFrom.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(filters.dateTo.toISOString()).toBe("2026-12-07T23:59:59.999Z");
  });

  it("report coverage as unknown without records, under the names the client reads", async () => {
    list.mockResolvedValue([]);
    const signed = await complianceService.generateReport({
      reportType: "signature-coverage",
      format: "json",
    });
    const reasons = await complianceService.generateReport({
      reportType: "change-reasons",
      format: "json",
    });
    expect(signed).toMatchObject({ signatureCoverage: null, totalRecords: 0 });
    expect(reasons).toMatchObject({ reasonCoverage: null, totalRecords: 0 });
    list.mockResolvedValue([
      { electronicSignature: { meaning: "approved" }, reasonForChange: "fix" },
      { electronicSignature: null, reasonForChange: " " },
    ]);
    expect(
      await complianceService.generateReport({
        reportType: "signature-coverage",
        format: "json",
      }),
    ).toMatchObject({ signatureCoverage: 50 });
  });
});
