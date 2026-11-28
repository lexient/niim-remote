import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createHttpServer } from "../src/http.js";
import { FakePrinter, labels } from "./helpers.js";

async function serve(printer) {
  const server = createHttpServer({ labels: labels(5), printer, version: "test", log: () => {} });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

describe("with a working printer", () => {
  const printer = new FakePrinter();
  let server;
  let base;
  before(async () => ({ server, base } = await serve(printer)));
  after(() => server.close());

  test("the web page and API description", async () => {
    const page = await fetch(`${base}/`);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(await page.text(), /Label printer/);
    const api = await (await fetch(`${base}/api`)).json();
    assert.ok(api.routes["POST /print"]);
    assert.ok(api.fields.copies);
    assert.deepEqual(api.printable_area_mm, [25.5, 11.6]);
  });

  test("health does not need the printer", async () => {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
  });

  test("previews return PNGs, with warnings for the realistic one", async () => {
    const plain = await fetch(`${base}/preview?text=Hello&bold=1`);
    assert.equal(plain.headers.get("content-type"), "image/png");
    const realistic = await fetch(`${base}/preview?text=Hello&realistic=1`);
    assert.deepEqual(JSON.parse(realistic.headers.get("x-label-warnings")), []);
    const posted = await fetch(`${base}/preview`, { method: "POST", headers: { "Content-Type": "image/svg+xml" }, body: '<svg viewBox="0 0 240 96"></svg>' });
    assert.equal(posted.status, 200);
  });

  test("print accepts plain text with options in the query string", async () => {
    const response = await fetch(`${base}/print?copies=2&border=1`, { method: "POST", body: "Hello" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { printed: 2, seconds: 1 });
    assert.equal(printer.printed.at(-1).copies, 2);
    assert.equal(printer.printed.at(-1).label.info.kind, "text");
  });

  test("print accepts JSON", async () => {
    const response = await fetch(`${base}/print`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ svg: '<svg viewBox="0 0 240 96"><icon name="star" x="100" y="20" size="50"/></svg>', copies: 1 }),
    });
    assert.equal(response.status, 200);
    assert.equal(printer.printed.at(-1).label.info.kind, "svg");
  });

  test("bad requests explain what is wrong", async () => {
    const cases = [
      [{}, /exactly one/],
      [{ text: "a", quantity: 2 }, /quantity/],
      [{ text: "a", copies: 6 }, /copies/],
    ];
    for (const [body, message] of cases) {
      const response = await fetch(`${base}/print`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, message);
    }
    const broken = await fetch(`${base}/print`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    assert.equal(broken.status, 400);
  });

  test("other websites cannot print", async () => {
    const before = printer.printed.length;
    const response = await fetch(`${base}/print`, { method: "POST", headers: { Origin: "https://evil.example" }, body: "Hello" });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(printer.printed.length, before);
    const own = await fetch(`${base}/print`, { method: "POST", headers: { Origin: base }, body: "Hello" });
    assert.equal(own.status, 200);
  });

  test("unknown paths and methods", async () => {
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/print`)).status, 405);
  });
});

describe("with the printer switched off", () => {
  let server;
  let base;
  before(async () => ({ server, base } = await serve(new FakePrinter({ unavailable: true }))));
  after(() => server.close());

  test("print and status return 503", async () => {
    const print = await fetch(`${base}/print`, { method: "POST", body: "Hello" });
    assert.equal(print.status, 503);
    assert.match((await print.json()).error, /No printer found/);
    const status = await fetch(`${base}/status`);
    assert.equal(status.status, 503);
    assert.equal((await status.json()).online, false);
  });
});
