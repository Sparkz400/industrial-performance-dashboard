import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import tls from "node:tls";
import { once } from "node:events";
import * as opcua from "node-opcua";
import { Aedes } from "aedes";
import mqtt from "mqtt";
import { dailyFixture } from "./daily-fixture.mjs";

// C06: read-only MQTT ingestion from an owned TLS broker with a subscribe-only identity:
// mapping validation, duplicates, reordering, malformed payloads, broker restart, TLS and
// credential failures, Sparkplug B births/data/deaths; the collector never publishes.

// Minimal Protocol Buffers encoder for Sparkplug B fixtures (the collector itself never encodes).
const varint = (value) => {
  let n = BigInt.asUintN(64, BigInt(value));
  const out = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
  return Buffer.from(out);
};
const field = (no, wire, body) => Buffer.concat([varint((no << 3) | wire), body]);
const num = (no, value) => field(no, 0, varint(value));
const bytes = (no, body) => field(no, 2, Buffer.concat([varint(Buffer.byteLength(body)), Buffer.from(body)]));
const float = (value) => {
  const b = Buffer.alloc(4);
  b.writeFloatLE(value);
  return field(12, 5, b);
};
const spMetric = (m) =>
  Buffer.concat([
    ...(m.name === undefined ? [] : [bytes(1, m.name)]),
    ...(m.alias === undefined ? [] : [num(2, m.alias)]),
    ...(m.timestamp === undefined ? [] : [num(3, m.timestamp)]),
    ...(m.datatype === undefined ? [] : [num(4, m.datatype)]),
    ...(m.int === undefined ? [] : [num(10, m.int)]),
    ...(m.long === undefined ? [] : [num(11, m.long)]),
    ...(m.float === undefined ? [] : [float(m.float)]),
  ]);
const spPayload = ({ timestamp, seq, metrics }) =>
  Buffer.concat([
    ...(timestamp === undefined ? [] : [num(1, timestamp)]),
    ...metrics.map((m) => bytes(2, spMetric(m))),
    ...(seq === undefined ? [] : [num(3, seq)]),
  ]);
const sparkplugFilters = [
  ...["NBIRTH", "NDATA", "NDEATH"].map((type) => `spBv1.0/Plant/${type}/Line1`),
  ...["DBIRTH", "DDATA", "DDEATH"].map((type) => `spBv1.0/Plant/${type}/Line1/+`),
];
await dailyFixture(async ({ pool, call, sockets, actors, frontend, expect }) => {
  const directory = dirname(process.env.OPCUA_PKI_DIR);
  const certificate = async (name) => {
    const manager = new opcua.OPCUACertificateManager({ rootFolder: join(directory, `${name}-pki`), automaticallyAcceptUnknownCertificate: false });
    await manager.initialize();
    const file = join(directory, `${name}.pem`);
    await manager.createSelfSignedCertificate({
      outputFile: file,
      applicationUri: `urn:localhost:${name}`,
      subject: "/CN=localhost",
      dns: ["localhost"],
      ip: ["127.0.0.1"],
      startDate: new Date(Date.now() - 60000),
      validity: 1,
    });
    return { cert: await readFile(file, "utf8"), key: await readFile(manager.privateKey, "utf8") };
  };
  const tlsIdentity = await certificate("mqtt-broker");
  const strangerCa = (await certificate("mqtt-stranger")).cert;
  const passwords = { "pd-reader": "reader-fixture-secret", line: "line-fixture-secret" };
  const readable = new Set(["line/press", "line/count", ...sparkplugFilters]);
  const subscribed = new Map();
  const publishAttempts = [];
  let broker, server, port;
  const startBroker = async () => {
    broker = await Aedes.createBroker();
    broker.on("subscribe", (subscriptions, client) => {
      const topics = subscribed.get(client.id) ?? new Set();
      for (const sub of subscriptions) topics.add(sub.topic);
      subscribed.set(client.id, topics);
    });
    broker.authenticate = (client, username, password, done) => {
      const ok = passwords[username] && password?.toString() === passwords[username];
      if (ok) client.user = username;
      done(ok ? null : Object.assign(new Error("Bad username or password"), { returnCode: 4 }), !!ok);
    };
    // Broker ACL: the reader may subscribe to the mapped topics only and may never publish.
    broker.authorizeSubscribe = (client, sub, done) =>
      done(null, client.user === "line" || readable.has(sub.topic) ? sub : null);
    broker.authorizePublish = (client, packet, done) => {
      if (client.user === "pd-reader") {
        publishAttempts.push(client.id);
        return done(new Error("subscribe-only identity"));
      }
      done(null);
    };
    server = tls.createServer({ cert: tlsIdentity.cert, key: tlsIdentity.key }, broker.handle);
    server.listen(port ?? 0, "127.0.0.1");
    await once(server, "listening");
    port = server.address().port;
  };
  const stopBroker = async () => {
    await new Promise((resolve) => broker.close(resolve));
    for (const client of Object.values(broker.clients ?? {})) client.conn?.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
  await startBroker();
  const url = `mqtts://localhost:${port}`;
  const { setupOpcuaBridge } = await import("../server/dist/src/opcuaBridge.js");
  setupOpcuaBridge(sockets);
  const worker = (await import("../server/dist/src/queue/opcuaQueueWorker.js")).default;
  worker.start();
  const { mqttIngestion } = await import("../server/dist/src/services/mqttIngestion.js");
  await mqttIngestion.startAll();
  const line = mqtt.connect(url, { username: "line", password: passwords.line, ca: [tlsIdentity.cert], clientId: "line-plc", protocolVersion: 4 });
  try {
    await once(line, "connect");
    const [{ id: machine }] = (
      await pool.query("INSERT INTO machines(name,endpoint_url,ip,is_active) VALUES('MQTT line','opc.tcp://127.0.0.1:49987','127.0.0.1',false) RETURNING id")
    ).rows;
    const ok = async (role, method, path, body, status = 200) => {
      const r = await call(role, method, "/api/v1" + path, body);
      assert.equal(r.status(), status, await r.text());
      return r.json();
    };
    const source = (patch = {}, status = 201, role = "admin") =>
      ok(role, "POST", `/mqtt/machines/${machine}/sources`, {
        name: "Press line",
        brokerUrl: url,
        caCertificate: tlsIdentity.cert,
        username: "pd-reader",
        password: passwords["pd-reader"],
        mappings: [
          { topic: "line/press", nodeKey: "Pressure", valuePointer: "/p", timestampPointer: "/ts", dataType: "Double" },
          { topic: "line/count", nodeKey: "Count", valuePointer: "/n", timestampPointer: "/ts", dataType: "UInt32" },
        ],
        ...patch,
      }, status);
    await source({}, 403, "operator");
    await source({ brokerUrl: `mqtt://localhost:${port}` }, 400);
    // Every signed-in user sees the URL, so credentials or options in it are refused.
    await source({ brokerUrl: url.replace("mqtts://", "mqtts://reader:secret@") }, 400);
    await source({ brokerUrl: `${url}?clientId=other` }, 400);
    // A source saved before that rule: its URL credentials move into the sealed fields and
    // its URL is cleaned on the source and in its stored readings.
    const legacyUrl = url.replace("mqtts://", "mqtts://legacy%40reader:se%3Acret@") + "?clientId=old";
    const [{ id: legacy }] = (
      await pool.query(
        "INSERT INTO mqtt_sources(machine_id,name,broker_url,ca_certificate,client_id,mappings,is_active,created_by) VALUES($1,'Legacy',$2,$3,'legacy-reader',$4,false,(SELECT id FROM users WHERE username='admin')) RETURNING id",
        [machine, legacyUrl, tlsIdentity.cert, JSON.stringify([{ topic: "line/legacy", nodeKey: "Legacy", valuePointer: "/p", timestampPointer: "/ts", dataType: "Double" }])],
      )
    ).rows;
    await pool.query(
      "INSERT INTO opcua_data(node_key,timestamp,machine_id,value,status_code,signal_metadata) VALUES('Legacy',now(),$1,1,'Good',$2)",
      [machine, JSON.stringify({ endpointUrl: legacyUrl, namespaceUri: legacyUrl, identifier: "line/legacy#/p" })],
    );
    const { moveBrokerUrlCredentials } = await import("../server/dist/src/services/mqttIngestion.js");
    const { openMachineSecret } = await import("../server/dist/src/services/machineIdentity.js");
    await moveBrokerUrlCredentials();
    const moved = (await pool.query("SELECT broker_url,username,encrypted_password FROM mqtt_sources WHERE id=$1", [legacy])).rows[0];
    assert.equal(moved.broker_url, url);
    assert.equal(moved.username, "legacy@reader");
    assert.equal((await openMachineSecret(machine, moved.encrypted_password)).password, "se:cret");
    const metadata = (await pool.query("SELECT signal_metadata FROM opcua_data WHERE machine_id=$1 AND node_key='Legacy'", [machine])).rows[0].signal_metadata;
    assert.deepEqual([metadata.endpointUrl, metadata.namespaceUri, metadata.identifier], [url, url, "line/legacy#/p"]);
    await pool.query("DELETE FROM opcua_data WHERE machine_id=$1 AND node_key='Legacy'", [machine]);
    await pool.query("DELETE FROM mqtt_sources WHERE id=$1", [legacy]);
    await source({ mappings: [{ topic: "line/#", nodeKey: "All", valuePointer: "/p", timestampPointer: "/ts", dataType: "Double" }] }, 400);
    await source({ caCertificate: "-----BEGIN CERTIFICATE-----\nnot a certificate\n-----END CERTIFICATE-----" }, 400);
    const press = await source();
    assert.equal(press.password, undefined);
    assert.equal(press.encryptedPassword, undefined, "Secrets are never returned");
    await source({ name: "Clash" }, 400); // Pressure already has a source
    const status = async (id) =>
      (await ok("admin", "GET", `/mqtt/machines/${machine}/sources`)).find((s) => s.id === id).status;
    await expect.poll(async () => (await status(press.id))?.state, { timeout: 15000 }).toBe("connected");
    const sealed = (await pool.query("SELECT encrypted_password FROM mqtt_sources WHERE id=$1", [press.id])).rows[0].encrypted_password;
    assert.ok(sealed && !sealed.includes(passwords["pd-reader"]), "The broker password is sealed at rest");

    const publish = (topic, body) =>
      new Promise((resolve, reject) =>
        line.publish(topic, typeof body === "string" ? body : JSON.stringify(body), { qos: 1 }, (e) => (e ? reject(e) : resolve())),
      );
    const t = (minute) => new Date(Date.UTC(2026, 5, 1, 6, minute)).toISOString();
    await publish("line/press", { ts: t(10), p: 1.5 });
    await publish("line/press", { ts: t(10), p: 1.5 }); // redelivered duplicate
    await publish("line/press", { ts: t(5), p: 1.2 }); // arrives late, out of order
    await publish("line/press", "not json");
    await publish("line/press", { ts: t(15) }); // no value: stored bad, gap stays unknown
    await publish("line/count", { ts: t(10), n: 10 });
    await publish("line/secret", { ts: t(10), p: 99 }); // never subscribed
    const rows = async () =>
      (
        await pool.query(
          "SELECT node_key,timestamp,value,status_code FROM opcua_data WHERE machine_id=$1 ORDER BY node_key,timestamp",
          [machine],
        )
      ).rows.map((r) => [r.node_key, r.timestamp.toISOString(), r.value, r.status_code]);
    const expected = [
      ["Count", t(10), 10, "Good"],
      ["Pressure", t(5), 1.2, "Good"],
      ["Pressure", t(10), 1.5, "Good"],
      ["Pressure", t(15), null, "BadDecodingError"],
    ];
    await expect.poll(rows, { timeout: 15000 }).toEqual(expected);
    const counted = await status(press.id);
    assert.equal(counted.rejected, 1);
    assert.equal(counted.lastRejection, "Payload is not JSON");

    // A redelivery after the database committed the reading is still stored once.
    await expect.poll(async () => (await worker.getHealth()).pendingMeasurements, { timeout: 15000 }).toBe(0);
    await publish("line/press", { ts: t(10), p: 1.5 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.deepEqual(await rows(), expected);

    // A failed spool write is not acknowledged: the collector reconnects and the broker
    // redelivers the message, which is then stored exactly once.
    const enqueue = worker.enqueue;
    let attempts = 0;
    worker.enqueue = async (...args) => {
      if (attempts++ === 0) throw new Error("Owned spool failure");
      return enqueue.apply(worker, args);
    };
    try {
      await publish("line/press", { ts: t(12), p: 1.7 });
      expected.splice(3, 0, ["Pressure", t(12), 1.7, "Good"]);
      await expect.poll(rows, { timeout: 20000 }).toEqual(expected);
    } finally {
      worker.enqueue = enqueue;
    }
    assert.ok(attempts >= 2, "The failed message was delivered again");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual(await rows(), expected);

    // Sparkplug B: a read-only source for one edge node and its device on a second machine.
    const [{ id: spMachine }] = (
      await pool.query("INSERT INTO machines(name,endpoint_url,ip,is_active) VALUES('Sparkplug line','opc.tcp://127.0.0.1:49988','127.0.0.1',false) RETURNING id")
    ).rows;
    const spSource = (mappings, status = 201, name = "Sparkplug edge node") =>
      ok("admin", "POST", `/mqtt/machines/${spMachine}/sources`, {
        name,
        brokerUrl: url,
        caCertificate: tlsIdentity.cert,
        username: "pd-reader",
        password: passwords["pd-reader"],
        payloadFormat: "sparkplug-b",
        mappings,
      }, status);
    await spSource([{ groupId: "Plant/#", edgeNodeId: "Line1", deviceId: null, metric: "Count", nodeKey: "SpBad", dataType: "UInt32" }], 400);
    await spSource([{ topic: "line/press", nodeKey: "SpBad", valuePointer: "/p", timestampPointer: "/ts", dataType: "Double" }], 400);
    const sp = await spSource([
      { groupId: "Plant", edgeNodeId: "Line1", deviceId: null, metric: "Line/Count", nodeKey: "SpCount", dataType: "UInt32" },
      { groupId: "Plant", edgeNodeId: "Line1", deviceId: "Press", metric: "Pressure", nodeKey: "SpPressure", dataType: "Float" },
    ]);
    assert.equal(sp.payloadFormat, "sparkplug-b");
    const spStatus = async () =>
      (await ok("admin", "GET", `/mqtt/machines/${spMachine}/sources`)).find((s) => s.id === sp.id).status;
    await expect.poll(async () => (await spStatus())?.state, { timeout: 15000 }).toBe("connected");
    await expect.poll(() => [...(subscribed.get(sp.clientId) ?? [])].sort(), { timeout: 15000 }).toEqual([...sparkplugFilters].sort());
    assert.deepEqual((await spStatus()).sparkplug, { "Plant/Line1": "waiting for birth", "Plant/Line1/Press": "waiting for birth" });
    const publishRaw = (topic, body) =>
      new Promise((resolve, reject) => line.publish(topic, body, { qos: 1 }, (e) => (e ? reject(e) : resolve())));
    const at = (minute) => Date.UTC(2026, 5, 1, 7, minute);
    const node = (type) => `spBv1.0/Plant/${type}/Line1`;
    const device = (type) => `spBv1.0/Plant/${type}/Line1/Press`;
    const birth = (bdSeq, minute, count) =>
      spPayload({ timestamp: at(minute), seq: 0, metrics: [{ name: "bdSeq", datatype: 8, long: bdSeq }, { name: "Line/Count", alias: 1, timestamp: at(minute), datatype: 7, int: count }] });
    const countData = spPayload({ timestamp: at(2), seq: 1, metrics: [{ alias: 1, timestamp: at(2), int: 101 }] });
    await publishRaw(node("NDATA"), spPayload({ timestamp: at(0), seq: 5, metrics: [{ alias: 1, timestamp: at(0), int: 1 }] })); // alias before any birth
    await publishRaw(node("NBIRTH"), birth(3, 1, 100));
    await publishRaw(node("NDATA"), countData);
    await publishRaw(node("NDATA"), countData); // redelivered duplicate
    await publishRaw(device("DBIRTH"), spPayload({ timestamp: at(2), seq: 2, metrics: [{ name: "Pressure", alias: 2, timestamp: at(2), datatype: 9, float: 2.5 }] }));
    await publishRaw(device("DDATA"), spPayload({ timestamp: at(3), seq: 3, metrics: [{ alias: 2, timestamp: at(3), float: 2.75 }] }));
    await publishRaw(node("NDEATH"), spPayload({ metrics: [{ name: "bdSeq", datatype: 8, long: 2 }] })); // will of an earlier session
    await publishRaw(device("DDEATH"), spPayload({ timestamp: at(4), seq: 4, metrics: [] }));
    await publishRaw(node("NDEATH"), spPayload({ metrics: [{ name: "bdSeq", datatype: 8, long: 3 }] }));
    await publishRaw(node("NBIRTH"), birth(4, 10, 110));
    const spRows = async () =>
      (
        await pool.query(
          "SELECT node_key,timestamp,value,status_code FROM opcua_data WHERE machine_id=$1 ORDER BY node_key,timestamp",
          [spMachine],
        )
      ).rows.map((r) => [r.node_key, r.timestamp < new Date(at(59)) ? r.timestamp.toISOString() : "received", r.value, r.status_code]);
    const iso = (minute) => new Date(at(minute)).toISOString();
    // The timestamp-less node death lies just after the node's last message (DDEATH at 07:04), not at arrival.
    const died = new Date(at(4) + 1).toISOString();
    const spExpected = [
      ["SpCount", iso(1), 100, "Good"],
      ["SpCount", iso(2), 101, "Good"],
      ["SpCount", died, null, "BadCommunicationError"],
      ["SpCount", iso(10), 110, "Good"],
      ["SpPressure", iso(2), 2.5, "Good"],
      ["SpPressure", iso(3), 2.75, "Good"],
      ["SpPressure", iso(4), null, "BadCommunicationError"],
      ["SpPressure", died, null, "BadCommunicationError"],
    ];
    await expect.poll(spRows, { timeout: 15000 }).toEqual(spExpected);
    // After the database committed them, a redelivered data message is still stored once.
    await expect.poll(async () => (await worker.getHealth()).pendingMeasurements, { timeout: 15000 }).toBe(0);
    await publishRaw(node("NDATA"), countData);
    await expect.poll(async () => (await spStatus()).accepted, { timeout: 15000 }).toBe(10);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual(await spRows(), spExpected);
    const spCounted = await spStatus();
    assert.equal(spCounted.rejected, 1);
    assert.equal(spCounted.lastRejection, "Alias-only metric while waiting for a birth certificate");
    assert.deepEqual(spCounted.sparkplug, { "Plant/Line1": "born", "Plant/Line1/Press": "waiting for birth" });

    // Broker ACL refuses publishing for the reader identity; the collector itself never tried.
    const intruder = mqtt.connect(url, { username: "pd-reader", password: passwords["pd-reader"], ca: [tlsIdentity.cert], clientId: "reader-negative", protocolVersion: 4, reconnectPeriod: 0 });
    await once(intruder, "connect");
    intruder.publish("line/press", JSON.stringify({ ts: t(30), p: 7 }), { qos: 1 });
    await expect.poll(() => publishAttempts.length).toBe(1);
    assert.deepEqual(publishAttempts, ["reader-negative"]);
    await intruder.endAsync(true);

    // Broker restart: the subscriber reconnects and resumes.
    await stopBroker();
    await expect.poll(async () => (await status(press.id))?.state, { timeout: 15000 }).not.toBe("connected");
    await startBroker();
    await line.endAsync(true);
    const relined = mqtt.connect(url, { username: "line", password: passwords.line, ca: [tlsIdentity.cert], clientId: "line-plc", protocolVersion: 4 });
    await once(relined, "connect");
    await expect.poll(async () => (await status(press.id))?.state, { timeout: 20000 }).toBe("connected");
    await new Promise((resolve) => setTimeout(resolve, 500));
    relined.publish("line/press", JSON.stringify({ ts: t(20), p: 2 }), { qos: 1 });
    await expect.poll(async () => (await rows()).length, { timeout: 15000 }).toBe(expected.length + 1);
    await relined.endAsync(true);

    // A broker certificate from another CA and a wrong password are refused and shown.
    const mapping = (nodeKey) => [{ topic: "line/press", nodeKey, valuePointer: "/p", timestampPointer: "/ts", dataType: "Double" }];
    const stranger = await source({ name: "Wrong CA", caCertificate: strangerCa, mappings: mapping("PressureB") });
    await expect.poll(async () => (await status(stranger.id))?.lastError ?? "", { timeout: 15000 }).toMatch(/certificate|self.signed/i);
    const denied = await source({ name: "Wrong password", password: "not-the-password", mappings: mapping("PressureC") });
    await expect.poll(async () => (await status(denied.id))?.lastError ?? "", { timeout: 15000 }).toMatch(/not authorized|bad user|password/i);
    assert.equal((await pool.query("SELECT count(*)::int n FROM opcua_data WHERE node_key IN ('PressureB','PressureC')")).rows[0].n, 0);

    // The administrator sees the sources' state and disables one in the browser.
    const page = await actors.admin.newPage();
    await page.goto(`${frontend}/production`);
    await page.getByRole("tab", { name: "Commission machine" }).click();
    await page.getByLabel("MQTT machine").click();
    await page.getByRole("option", { name: "MQTT line" }).click();
    // Eight readings arrived (two were repeats of stored ones); six rows exist.
    await expect(page.getByText(/^connected · readings received: 8 \(repeats are stored once\) · refused messages: 1 · last refusal: Payload is not JSON$/)).toBeVisible();
    await page.getByRole("button", { name: "Disable source Wrong CA" }).click();
    await expect(page.getByRole("button", { name: "Enable source Wrong CA" })).toBeVisible();
    await page.screenshot({ path: ".local/daily-evidence/mqtt-sources.png", fullPage: true });
    // The Sparkplug source shows its node and device state; a second one is added in the form.
    await page.getByLabel("MQTT machine").click();
    await page.getByRole("option", { name: "Sparkplug line" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Plant/Line1: born · Plant/Line1/Press: waiting for birth" })).toBeVisible();
    await expect(page.getByText("Plant/Line1: Line/Count → SpCount, Plant/Line1/Press: Pressure → SpPressure", { exact: false })).toBeVisible();
    await page.getByLabel("Payload format").click();
    await page.getByRole("option", { name: "Sparkplug B (edge nodes and devices)" }).click();
    await expect(page.getByText(/never publish: no host state and no rebirth request/)).toBeVisible();
    const metricMappings = page.getByLabel("Metric mappings (JSON)");
    await expect(metricMappings).toHaveValue(/"edgeNodeId": "Line1"/);
    await page.getByLabel("Source name").fill("Sparkplug speed");
    await page.getByLabel("Broker URL (mqtts only)").fill(url);
    await page.getByLabel("Broker CA certificate (PEM)").fill(tlsIdentity.cert);
    await page.getByLabel("Subscribe-only user").fill("pd-reader");
    await page.getByLabel("Broker password").fill(passwords["pd-reader"]);
    await metricMappings.fill(JSON.stringify([{ groupId: "Plant", edgeNodeId: "Line1", deviceId: null, metric: "Speed", nodeKey: "SpSpeed", dataType: "Double" }]));
    await page.getByRole("button", { name: "Add MQTT source" }).click();
    await expect(page.getByText("Sparkplug speed · " + url + " · Plant/Line1: Speed → SpSpeed")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Plant/Line1: waiting for birth" })).toBeVisible();
    await page.screenshot({ path: ".local/daily-evidence/mqtt-sparkplug-sources.png", fullPage: true });
    await page.close();
    assert.equal(
      (await pool.query("SELECT payload_format FROM mqtt_sources WHERE name='Sparkplug speed'")).rows[0].payload_format,
      "sparkplug-b",
    );
    assert.equal((await pool.query("SELECT is_active FROM mqtt_sources WHERE id=$1", [stranger.id])).rows[0].is_active, false);
    console.log(JSON.stringify({ mqttIngestion: "passed", stored: expected.length + 1 }));
  } finally {
    await line.endAsync(true).catch(() => {});
    await mqttIngestion.stopAll();
    await stopBroker().catch(() => {});
    // The bridge started the webhook outbox loop; stop it so the process can exit.
    await (await import("../server/dist/src/services/webhookService.js")).webhookService.stop();
  }
});
