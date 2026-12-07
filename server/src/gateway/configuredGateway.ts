import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import config from "../config/config.js";
import certificates from "../opc-ua/services/certificateManager.js";
import logger from "../utils/logger.js";
import { startLegacyGateway } from "./legacyGateway.js";

let gateway: Awaited<ReturnType<typeof startLegacyGateway>> | undefined;

export async function startConfiguredGateway() {
  if (config.RECOVERY_MODE || !config.ENABLE_LEGACY_GATEWAY) return;
  if (gateway) return gateway;
  const directory = resolve(dirname(config.OPCUA_SPOOL_PATH), "gateway");
  const input = JSON.parse(
    await readFile(resolve(directory, "config.json"), "utf8"),
  );
  await certificates.ensureInitialized();
  const client = new X509Certificate(
    await readFile(certificates.certificateFile!),
  );
  // An expired app certificate must not stop the server: the admin renews it in the app.
  if (Date.parse(client.validTo) <= Date.now()) {
    logger.error(
      `[Gateway] Not started: the app client certificate expired on ${client.validTo}. Regenerate it under Settings → Certificates, then restart.`,
    );
    return;
  }
  gateway = await startLegacyGateway({
    ...input,
    // Keep the gateway identity inside the same backed-up data volume.
    pkiDirectory: resolve(directory, "pki"),
    trustedClientCertificate: certificates.certificateFile,
  });
  if (gateway.certificateRenewed)
    logger.warn(
      `[Gateway] Certificate renewed with the same key, valid until ${gateway.certificateValidTo}. Trust the new gateway certificate under Settings → Certificates; readings stay unknown until then.`,
    );
  return gateway;
}

export async function stopConfiguredGateway() {
  await gateway?.stop();
  gateway = undefined;
}
