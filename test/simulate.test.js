import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { labels } from "./helpers.js";

const l = labels();
const svg = (body) => `<svg viewBox="0 0 240 96">${body}</svg>`;

test("a clean label has no warnings and a bigger picture", async () => {
  const label = await l.render({ text: "Hello" });
  const { canvas, warnings } = l.simulate(label);
  assert.deepEqual(warnings, []);
  assert.ok(canvas.width > label.canvas.width * 3);
});

test("ink off the sticker and outside the safe area is reported", async () => {
  const label = await l.render({ svg: svg('<rect x="0" y="40" width="30" height="10"/>') });
  const { warnings } = l.simulate(label);
  assert.match(warnings.join(" "), /fall off the sticker/);
  assert.match(warnings.join(" "), /outside the safe area/);
});

test("small svg text is reported", async () => {
  const label = await l.render({ svg: svg('<text x="40" y="50" font-family="Sans" font-size="8">tiny</text>') });
  assert.match(l.simulate(label).warnings.join(" "), /Smallest font-size is 8; below about 11/);
});

test("tiny text from a long message is reported", async () => {
  const label = await l.render({ text: "word ".repeat(80) });
  assert.match(l.simulate(label).warnings.join(" "), /Capital letters are only/);
});

test("grey images are reported", async () => {
  const source = createCanvas(100, 40);
  const ctx = source.getContext("2d");
  ctx.fillStyle = "#888";
  ctx.fillRect(0, 0, 100, 40);
  const label = await l.render({ image: source.toBuffer("image/png").toString("base64") });
  assert.match(l.simulate(label).warnings.join(" "), /mid-grey/);
});
