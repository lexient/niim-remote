import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("defaults", () => {
  const config = loadConfig({});
  assert.equal(config.port, 8740);
  assert.equal(config.printer, "");
  assert.equal(config.idleDisconnectMs, 120_000);
  assert.equal(config.keepaliveMs, 0);
  assert.equal(config.maxCopies, 20);
  assert.equal(config.profile.print_task, "D110");
});

test("empty values count as unset", () => {
  const config = loadConfig({ PORT: "", PRINTER: "", KEEPALIVE_MIN: "" });
  assert.equal(config.port, 8740);
  assert.equal(config.keepaliveMs, 0);
});

test("values are converted to milliseconds", () => {
  const config = loadConfig({ IDLE_DISCONNECT_S: "30", KEEPALIVE_MIN: "10", PRINTER: "D110-123" });
  assert.equal(config.idleDisconnectMs, 30_000);
  assert.equal(config.keepaliveMs, 600_000);
  assert.equal(config.printer, "D110-123");
});

test("bad values stop startup with the variable name", () => {
  assert.throws(() => loadConfig({ PORT: "eighty" }), /PORT/);
  assert.throws(() => loadConfig({ PROFILE: "/nonexistent/profile.json" }), /ENOENT/);
});
