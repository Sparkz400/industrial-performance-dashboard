import { expect, it, vi } from "vitest";
import {
  LATE_SAMPLE_WINDOW_MS,
  OpcuaSocketService,
} from "../../socket/services/OpcuaSocketService.js";
vi.mock("../../utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn() },
}));

it("broadcasts unchanged values when quality changes, independently per machine", () => {
  const emit = vi.fn();
  const to = vi.fn((_room: string) => ({ emit }));
  const service = new OpcuaSocketService({ to } as never);
  const sample = {
    key: "Count",
    label: "Count",
    value: 10,
    timestamp: new Date(),
    dataType: "UInt32",
    statusCode: "Good",
    machineId: 1,
  };
  service.broadcastNodeChange(sample);
  service.broadcastNodeChange(sample);
  expect(emit).toHaveBeenCalledTimes(1);
  service.broadcastNodeChange({ ...sample, statusCode: "BadNoCommunication" });
  expect(emit).toHaveBeenCalledTimes(2);
  expect(emit.mock.lastCall?.[1].statusCode).toBe("BadNoCommunication");
  service.broadcastNodeChange({ ...sample, machineId: 2 });
  expect(emit).toHaveBeenCalledTimes(3);
  // Machine data never reaches the key-only room, whose name could collide with "opcua-<id>-<key>".
  expect(to.mock.calls.map(([room]) => room)).toEqual([
    "opcua-1-Count",
    "opcua-1-Count",
    "opcua-2-Count",
  ]);
});

it("keeps legacy unscoped data in key-only rooms", () => {
  const emit = vi.fn();
  const to = vi.fn(() => ({ emit }));
  new OpcuaSocketService({ to } as never).broadcastNodeChange({
    key: "Count",
    label: "Count",
    value: 1,
    timestamp: new Date(),
    dataType: "UInt32",
    statusCode: "Good",
  });
  expect(to).toHaveBeenCalledWith("opcua-Count");
});

it("does not show a late sample as current, but follows a clock set back", () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 7, 12) });
  try {
    const emit = vi.fn();
    const service = new OpcuaSocketService({ to: () => ({ emit }) } as never);
    const at = (minute: number, value: number, statusCode = "Good") => ({
      key: "Pressure",
      label: "Pressure",
      value,
      timestamp: new Date(Date.UTC(2026, 11, 7, 11, minute)),
      dataType: "Double",
      statusCode,
      machineId: 1,
    });
    service.broadcastNodeChange(at(10, 1.5));
    service.broadcastNodeChange(at(5, 1.2)); // late redelivery
    expect(emit.mock.calls.map(([, d]) => d.value)).toEqual([1.5]);
    service.broadcastNodeChange(at(11, 1.6));
    // A future-dated sample is shown as bad but does not block the real ones.
    service.broadcastNodeChange(at(90, 9, "BadSourceClock"));
    service.broadcastNodeChange(at(12, 1.7));
    // The device clock was set back an hour: after the window its samples are followed.
    vi.advanceTimersByTime(LATE_SAMPLE_WINDOW_MS);
    service.broadcastNodeChange({
      ...at(13, 1.8),
      timestamp: new Date(Date.UTC(2026, 11, 7, 10, 13)),
    });
    expect(emit.mock.calls.map(([, d]) => d.value)).toEqual([
      1.5, 1.6, 9, 1.7, 1.8,
    ]);
  } finally {
    vi.useRealTimers();
  }
});
