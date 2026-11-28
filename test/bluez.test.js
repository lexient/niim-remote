import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { BluezClient } from "../src/bluez.js";
import { PrinterUnavailable } from "../src/errors.js";
import { createPrinter } from "../src/printer.js";
import { FakeBluez } from "./fake_bluez.js";
import { profile } from "./helpers.js";

mock.method(console, "warn", () => {});

function setup(address = "", options = {}) {
  const bluez = new FakeBluez(options);
  const client = new BluezClient(address, { openBus: () => bluez, findTimeoutMs: 1200 });
  return { bluez, client };
}

test("connects to a recorded D110 and reads its status", async () => {
  const { bluez, client } = setup();
  const result = await client.connect();
  assert.equal(result.deviceName, "D110-TEST000001");
  assert.equal(client.isConnected(), true);
  const heartbeat = await client.fetchHeartbeatData();
  assert.equal(heartbeat.batteryPercents, 75);
  const rfid = await client.fetchRfidInfo();
  assert.equal(rfid.labelRfidInfo.allPaper, 252);
  assert.equal(client.getModelMetadata().model, "D110");
  assert.ok(bluez.written.length > 10);
  assert.ok(bluez.written.every((w) => w.type === "command"));
  await client.disconnect();
  assert.deepEqual(bluez.calls.slice(-2), ["StopNotify", "Disconnect"]);
});

test("finds the printer by address or name", async () => {
  for (const wanted of ["00:11:22:33:44:55", "d110-test000001"]) {
    const { client } = setup(wanted);
    await client.connect();
    assert.equal(client.isConnected(), true);
    await client.disconnect();
  }
});

test("a printer that isn't there is reported after scanning", async () => {
  const { bluez, client } = setup("B1-OTHER");
  await assert.rejects(client.connect(), (e) => e instanceof PrinterUnavailable && /B1-OTHER not found/.test(e.message));
  assert.deepEqual(bluez.calls, ["SetDiscoveryFilter le", "StartDiscovery", "StopDiscovery"]);
});

test("the classic Bluetooth twin of a printer is skipped in favour of a fresh LE scan", async () => {
  const { bluez, client } = setup("", { visible: false, classicTwin: true });
  await client.connect();
  assert.equal(client.isConnected(), true);
  assert.deepEqual(bluez.calls.slice(0, 3), ["SetDiscoveryFilter le", "StartDiscovery", "StopDiscovery"]);
  await client.disconnect();
});

test("a powered-off adapter is reported", async () => {
  const { client } = setup("", { powered: false });
  await assert.rejects(client.connect(), /powered off/);
});

test("repeated connections leave no signal subscriptions behind", async () => {
  const { bluez, client } = setup();
  for (let i = 0; i < 10; i++) {
    await client.connect();
    assert.equal(bluez.listeners(), 2);
    await client.disconnect();
    assert.equal(bluez.listeners(), 0);
  }
});

test("a dropped connection is noticed and cleaned up", async () => {
  const { bluez, client } = setup();
  await client.connect();
  let disconnected = false;
  client.on("disconnect", () => (disconnected = true));
  bluez.dropConnection();
  assert.equal(disconnected, true);
  assert.equal(client.isConnected(), false);
  assert.equal(bluez.listeners(), 0);
});

test("an aborted connection attempt disconnects the device", async () => {
  const { bluez, client } = setup("", { hangOnConnect: true });
  const abort = new AbortController();
  setTimeout(() => abort.abort(new Error("gave up")), 20);
  await assert.rejects(client.connect({ signal: abort.signal }), /gave up/);
  assert.equal(bluez.calls.at(-1), "Disconnect");
  assert.equal(bluez.listeners(), 0);
});

test("a D-Bus failure ends the attempt at once", async () => {
  const { bluez, client } = setup("", { hangOnConnect: true });
  setTimeout(() => bluez.emit("error", new Error("connection lost")), 20);
  await assert.rejects(client.connect(), /D-Bus: connection lost/);
});

test("the printer service reports status through the real client", async (t) => {
  const { client } = setup();
  const printer = createPrinter({ client, profile, idleDisconnectMs: 1000, log: () => {} });
  t.after(() => printer.stop());
  const status = await printer.status();
  assert.equal(status.online, true);
  assert.equal(status.battery_percent, 75);
  assert.equal(status.labels.remaining, 127);
});
