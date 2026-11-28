import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { BadRequest } from "../src/errors.js";
import { inkCount, inkOutside, labels } from "./helpers.js";

const l = labels(5);

test("short text is large and stays inside the safe area", async () => {
  const label = await l.render(l.parseLabel({ text: "Hi" }));
  assert.equal(label.info.kind, "text");
  assert.ok(label.info.fontPx >= 60, `font ${label.info.fontPx}px`);
  assert.equal(inkOutside(label, l.geometry.safe), 0);
});

test("a long word is split over lines instead of shrinking", async () => {
  const label = await l.render(l.parseLabel({ text: "Supercalifragilisticexpialidocious" }));
  assert.ok(label.info.fontPx >= 20, `font ${label.info.fontPx}px`);
  assert.ok(label.info.lines >= 2);
});

test("border and bold add ink", async () => {
  const plain = await l.render({ text: "Box" });
  const boxed = await l.render({ text: "Box", border: true, bold: true });
  assert.ok(inkCount(boxed) > inkCount(plain));
});

test("exactly one of text, svg or image is required", () => {
  for (const input of [{}, { text: "   " }, { text: "a", svg: "<svg/>" }, { image: "AAAA", text: "b" }]) {
    assert.throws(() => l.parseLabel(input), BadRequest, JSON.stringify(input));
  }
});

test("unknown fields and wrong types are rejected", () => {
  assert.throws(() => l.parsePrint({ text: "a", quantity: 2 }), /quantity/);
  assert.throws(() => l.parseLabel({ text: "a", bold: "yes" }), /bold/);
});

test("copies are limited by the configured maximum", () => {
  assert.equal(l.parsePrint({ text: "a", copies: 5 }).copies, 5);
  assert.throws(() => l.parsePrint({ text: "a", copies: 6 }), /copies/);
  assert.throws(() => l.parsePrint({ text: "a", copies: 0 }), /copies/);
  assert.throws(() => l.parseLabel({ text: "a", copies: 1 }), /copies/);
});

test("images are scaled into the safe area", async () => {
  const source = createCanvas(300, 100);
  const ctx = source.getContext("2d");
  ctx.fillRect(0, 0, 300, 100);
  const image = source.toBuffer("image/png").toString("base64");
  const label = await l.render(l.parseLabel({ image: `data:image/png;base64,${image}` }));
  assert.equal(label.info.kind, "image");
  assert.equal(inkOutside(label, l.geometry.safe), 0);
  assert.ok(inkCount(label) > 10_000);
});

test("an unreadable image is a bad request", async () => {
  await assert.rejects(l.render({ image: Buffer.from("not an image").toString("base64") }), BadRequest);
});

test("the proof label draws the safe area border", () => {
  const label = l.proof();
  assert.equal(inkOutside(label, l.geometry.safe), 0);
  assert.ok(inkCount(label) > 500);
});
