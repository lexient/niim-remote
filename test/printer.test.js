import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { PrinterError, PrinterUnavailable } from "../src/errors.js";
import { createPrinter } from "../src/printer.js";
import { FakeClient, labels, profile, waitFor } from "./helpers.js";

const l = labels();
const quiet = () => {};

function setup(clientOptions, printerOptions = {}) {
  const client = new FakeClient(clientOptions);
  const printer = createPrinter({ client, profile, idleDisconnectMs: 1000, log: quiet, ...printerOptions });
  return { client, printer };
}

test("printing connects and sends the page with the copy count", async (t) => {
  const { client, printer } = setup();
  t.after(() => printer.stop());
  const result = await printer.print(await l.render({ text: "Hi" }), 3);
  assert.equal(result.printed, 3);
  assert.equal(client.connects, 1);
  assert.equal(client.pages.length, 1);
  assert.equal(client.pages[0].copies, 3);
  assert.equal(client.pages[0].name, "D110");
  assert.equal(client.pages[0].options.density, profile.density);
});

test("jobs run one at a time and reuse the connection", async (t) => {
  const { client, printer } = setup();
  t.after(() => printer.stop());
  const label = await l.render({ text: "Hi" });
  await Promise.all([printer.print(label), printer.print(label), printer.status()]);
  assert.equal(client.maxActive, 1);
  assert.equal(client.connects, 1);
  assert.equal(client.pages.length, 2);
});

test("a printer that cannot be reached is unavailable", async (t) => {
  const { client, printer } = setup({ failConnect: "No printer found" });
  t.after(() => printer.stop());
  await assert.rejects(printer.status(), (e) => e instanceof PrinterUnavailable && e.status === 503);
  assert.equal(printer.state().last_error.message, "No printer found");
  assert.equal(client.connected, false);
});

test("a brief Bluetooth error is retried once", async (t) => {
  const { client, printer } = setup({ failFirstConnect: "le-connection-abort-by-local" });
  t.after(() => printer.stop());
  assert.equal((await printer.status()).online, true);
  assert.equal(client.connects, 2);
});

test("a missing printer is not retried", async (t) => {
  const { client, printer } = setup({ failConnect: new PrinterUnavailable("No printer found") });
  t.after(() => printer.stop());
  await assert.rejects(printer.status(), PrinterUnavailable);
  assert.equal(client.connects, 1);
});

test("a failure during printing disconnects and reports a printer error", async (t) => {
  const { client, printer } = setup({ failPrint: "out of paper" });
  t.after(() => printer.stop());
  await assert.rejects(printer.print(await l.render({ text: "Hi" })), (e) => e instanceof PrinterError && e.status === 502);
  assert.equal(client.disconnects, 1);
});

test("a connection attempt that hangs is aborted inside the job", async (t) => {
  const { client, printer } = setup({ connectMs: Infinity }, { connectTimeoutMs: 30 });
  t.after(() => printer.stop());
  await assert.rejects(printer.status(), /timed out/);
  assert.equal(client.aborted, true);
  assert.equal(printer.state().busy, false);
});

test("the connection is dropped after the idle time", async (t) => {
  const { client, printer } = setup({}, { idleDisconnectMs: 20 });
  t.after(() => printer.stop());
  await printer.status();
  assert.equal(client.connected, true);
  assert.ok(await waitFor(() => !client.connected));
});

test("the keep-alive contacts the printer when idle", async (t) => {
  const { client, printer } = setup({}, { keepaliveMs: 20, idleDisconnectMs: 5 });
  t.after(() => printer.stop());
  printer.start();
  assert.ok(await waitFor(() => client.heartbeats >= 2), `heartbeats ${client.heartbeats}`);
});

test("a keep-alive without an answer is reported", async (t) => {
  const lines = [];
  const client = new FakeClient();
  client.fetchHeartbeatData = async () => undefined;
  const printer = createPrinter({ client, profile, idleDisconnectMs: 5, keepaliveMs: 10, log: (line) => lines.push(line) });
  t.after(() => printer.stop());
  printer.start();
  assert.ok(await waitFor(() => lines.includes("keep-alive failed: the printer did not answer")));
});

test("no keep-alive unless configured", async (t) => {
  const { client, printer } = setup();
  t.after(() => printer.stop());
  printer.start();
  await sleep(30);
  assert.equal(client.connects, 0);
});
