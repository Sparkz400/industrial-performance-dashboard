import { describe, it, expect } from "vitest";
import { X509Certificate } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as opcua from "node-opcua";
import { startLegacyGateway } from "../../gateway/legacyGateway.js";
import { createModbusSimulator } from "../../../simulation/modbusSimulationServer.js";

const DAY = 86_400_000;
const freePort = async () => {
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port;
  await new Promise((done) => reservation.close(done));
  return port;
};
const pki = async (rootFolder: string) => {
  const manager = new opcua.OPCUACertificateManager({
    rootFolder,
    automaticallyAcceptUnknownCertificate: false,
  });
  await manager.initialize();
  return manager;
};
const der = async (file: string) =>
  new X509Certificate(await readFile(file)).raw;

describe("legacy gateway certificate renewal", () => {
  it("renews an expired identity with the same key and needs new trust", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pd-gateway-cert-"));
    const simulator = await createModbusSimulator(0);
    const clientPki = await pki(join(directory, "client"));
    const clientFile = join(directory, "client", "client.pem");
    await clientPki.createSelfSignedCertificate({
      outputFile: clientFile,
      applicationUri: "urn:owned:test-client",
      subject: "/CN=OwnedClient",
      dns: ["localhost"],
      startDate: new Date(Date.now() - DAY),
      validity: 30,
    });
    const gatewayPki = join(directory, "gateway");
    const seed = await pki(gatewayPki);
    await seed.createSelfSignedCertificate({
      outputFile: join(gatewayPki, "gateway.pem"),
      applicationUri: "urn:performance-dashboard:gateway:Owned",
      subject: "/CN=Owned",
      dns: ["localhost"],
      ip: ["127.0.0.1"],
      startDate: new Date(Date.now() - 10 * DAY),
      validity: 1,
    });
    await seed.dispose();
    const expired = await der(join(gatewayPki, "gateway.pem"));
    await clientPki.trustCertificate(expired);
    // The finding: a trusted but expired gateway certificate is refused.
    expect(await clientPki.verifyCertificate(expired)).toBe(
      "BadCertificateTimeInvalid",
    );

    const input = {
      name: "Owned",
      namespaceUri: "urn:owned:registers",
      opcuaPort: await freePort(),
      pkiDirectory: gatewayPki,
      trustedClientCertificate: clientFile,
      modbus: {
        host: "127.0.0.1",
        port: simulator.port,
        unitId: 1,
        functionCode: 3,
        startAddress: 0,
        count: 3,
        timeoutMs: 1000,
        pollMs: 100,
      },
      tags: [
        { key: "Count", offset: 1, type: "uint32", wordOrder: "high-first" },
      ],
    };
    const connect = async () => {
      const client = opcua.OPCUAClient.create({
        securityMode: opcua.MessageSecurityMode.SignAndEncrypt,
        securityPolicy: opcua.SecurityPolicy.Basic256Sha256,
        clientCertificateManager: clientPki,
        certificateFile: clientFile,
        privateKeyFile: clientPki.privateKey,
        applicationUri: "urn:owned:test-client",
        endpointMustExist: false,
        connectionStrategy: { maxRetry: 0 },
      });
      try {
        await client.connect(
          `opc.tcp://localhost:${input.opcuaPort}/UA/LegacyGateway`,
        );
      } catch (error) {
        // A failed client keeps its hold on clientPki until disconnect, which would
        // leave the PKI's file watchers open when the directory is removed.
        await client.disconnect();
        throw error;
      }
      return client;
    };

    let gateway = await startLegacyGateway(input);
    try {
      expect(gateway.certificateRenewed).toBe(true);
      const renewed = await der(gateway.certificateFile);
      const [before, after] = [expired, renewed].map(
        (raw) => new X509Certificate(raw),
      );
      expect(after.fingerprint256).not.toBe(before.fingerprint256);
      expect(after.publicKey.export({ type: "spki", format: "der" })).toEqual(
        before.publicKey.export({ type: "spki", format: "der" }),
      );
      expect(Date.parse(after.validTo)).toBeGreaterThan(Date.now() + 300 * DAY);

      // Trust of the old certificate does not carry over.
      await expect(connect()).rejects.toThrow();
      await clientPki.trustCertificate(renewed);
      const client = await connect();
      const session = await client.createSession();
      const namespace = (await session.readNamespaceArray()).indexOf(
        input.namespaceUri,
      );
      let value: opcua.DataValue | undefined;
      for (let i = 0; i < 50 && !value?.statusCode.isGood(); i++) {
        value = await session.read({
          nodeId: `ns=${namespace};s=Count`,
          attributeId: opcua.AttributeIds.Value,
        });
        await new Promise((done) => setTimeout(done, 100));
      }
      expect(value?.statusCode.isGood()).toBe(true);
      await session.close();
      await client.disconnect();

      // A certificate far from expiry is kept on restart.
      await gateway.stop();
      gateway = await startLegacyGateway(input);
      expect(gateway.certificateRenewed).toBe(false);
      expect(await der(gateway.certificateFile)).toEqual(renewed);
    } finally {
      await gateway.stop();
      await clientPki.dispose();
      await simulator.stop();
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);
});
