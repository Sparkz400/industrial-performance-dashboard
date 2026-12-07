import { describe, it, expect, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as opcua from "node-opcua";

const directory = await mkdtemp(join(tmpdir(), "pd-configured-gateway-"));
const clientFile = join(directory, "client.pem");
const start = vi.fn();
const error = vi.fn();
vi.mock("../../config/config.js", () => ({
  default: {
    RECOVERY_MODE: false,
    ENABLE_LEGACY_GATEWAY: true,
    OPCUA_SPOOL_PATH: join(directory, "data", "measurements.sqlite"),
  },
}));
vi.mock("../../opc-ua/services/certificateManager.js", () => ({
  default: { ensureInitialized: async () => {}, certificateFile: clientFile },
}));
vi.mock("../../utils/logger.js", () => ({
  default: { error, warn: vi.fn(), info: vi.fn() },
}));
vi.mock("../../gateway/legacyGateway.js", () => ({
  startLegacyGateway: start,
}));
const { startConfiguredGateway } =
  await import("../../gateway/configuredGateway.js");

describe("integrated gateway", () => {
  it("is skipped, not fatal, when the app certificate has expired", async () => {
    try {
      const pki = new opcua.OPCUACertificateManager({
        rootFolder: join(directory, "pki"),
        automaticallyAcceptUnknownCertificate: false,
      });
      await pki.initialize();
      await pki.createSelfSignedCertificate({
        outputFile: clientFile,
        applicationUri: "urn:owned:expired-client",
        subject: "/CN=Expired",
        dns: ["localhost"],
        startDate: new Date(Date.now() - 10 * 86_400_000),
        validity: 1,
      });
      await pki.dispose();
      await mkdir(join(directory, "data", "gateway"), { recursive: true });
      await writeFile(join(directory, "data", "gateway", "config.json"), "{}");

      expect(await startConfiguredGateway()).toBeUndefined();
      expect(start).not.toHaveBeenCalled();
      expect(error.mock.calls[0][0]).toMatch(/client certificate expired/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
