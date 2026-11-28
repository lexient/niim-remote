import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttpServer } from "../src/http.js";
import { FakePrinter, labels } from "./helpers.js";

const printer = new FakePrinter();
let server;
let client;

before(async () => {
  server = createHttpServer({ labels: labels(5), printer, version: "test", log: () => {} });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
});

after(async () => {
  await client.close();
  server.close();
});

test("tools and instructions", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["preview", "print", "printer_status"]);
  const print = tools.find((t) => t.name === "print");
  assert.equal(print.inputSchema.properties.copies.maximum, 5);
  const instructions = client.getInstructions();
  assert.match(instructions, /viewBox="0 0 240 96"/);
  assert.match(instructions, /x 22-225, y 0-92/);
  assert.match(instructions, /0\.125 mm/);
});

test("preview returns a picture and the warnings", async () => {
  const result = await client.callTool({ name: "preview", arguments: { text: "Hello" } });
  assert.equal(result.content[0].type, "image");
  assert.equal(result.content[1].text, "No print problems spotted.");
});

test("print uses the same rules as HTTP", async () => {
  const ok = await client.callTool({ name: "print", arguments: { text: "Hello", copies: 2 } });
  assert.match(ok.content[0].text, /Printed 2 label/);
  assert.equal(printer.printed.at(-1).copies, 2);
  const both = await client.callTool({ name: "print", arguments: { text: "a", svg: "<svg/>" } });
  assert.equal(both.isError, true);
  assert.match(both.content[0].text, /exactly one/);
});

test("printer status", async () => {
  const result = await client.callTool({ name: "printer_status", arguments: {} });
  assert.equal(JSON.parse(result.content[0].text).online, true);
});
