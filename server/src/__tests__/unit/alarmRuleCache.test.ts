import { afterEach, expect, it, vi } from "vitest";
const getAllActiveRules = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../database/db.js", () => ({ default: {}, getReadDb: () => ({}) }));
vi.mock("../../repositories/alarmRepository.js", () => ({
  alarmRepository: { getAllActiveRules },
}));
import alarmEvaluator from "../../services/alarmService.js";

afterEach(() => vi.useRealTimers());

it("reloads alarm rules a process did not change itself within 5 seconds", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const entry = {
    id: "e1",
    data: {
      key: "Temp",
      label: "Temp",
      value: 1,
      timestamp: new Date(),
      machineId: 1,
    },
  };
  await alarmEvaluator.evaluate(entry);
  await alarmEvaluator.evaluate(entry);
  expect(getAllActiveRules).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(6000);
  await alarmEvaluator.evaluate(entry);
  expect(getAllActiveRules).toHaveBeenCalledTimes(2);
});
