import assert from "node:assert/strict";
import { test } from "node:test";
import { BadRequest } from "../src/errors.js";
import { fontFamilies } from "../src/fonts.js";
import { suggestIcons } from "../src/svg.js";
import { inkCount, labels } from "./helpers.js";

const l = labels();
const svg = (body) => `<svg viewBox="0 0 240 96">${body}</svg>`;

test("icons expand to Lucide drawings", async () => {
  const label = await l.render({ svg: svg('<icon name="carrot" x="30" y="10" size="60"/>') });
  assert.equal(label.info.kind, "svg");
  assert.ok(inkCount(label) > 300);
});

test("an unknown icon suggests similar names", async () => {
  await assert.rejects(l.render({ svg: svg('<icon name="fridge"/>') }), /unknown icon "fridge".*refrigerator/);
  assert.ok(suggestIcons("printer").includes("printer"));
});

test("font names map to installed families", async () => {
  assert.ok(fontFamilies.includes("Sans"));
  const label = await l.render({ svg: svg('<text x="30" y="60" font-family="Sans" font-size="40">Abc</text>') });
  assert.ok(inkCount(label) > 300);
  assert.equal(label.info.minFontPx, 40);
});

test("unsafe documents are rejected", async () => {
  const cases = [
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>',
    svg('<image href="http://example.com/a.png" width="10" height="10"/>'),
    svg('<rect width="10" height="10" fill="url(http://example.com/a.svg#p)"/>'),
    svg("<style>@import url(#x);</style>"),
    svg('<rect style="fill: url(\'file:///etc/passwd\')" width="9" height="9"/>'),
    "<html/>",
  ];
  for (const source of cases) await assert.rejects(l.render({ svg: source }), BadRequest, source);
});

test("local references are allowed", async () => {
  const body = '<defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="2" height="4"/></pattern></defs>';
  const label = await l.render({ svg: svg(`${body}<rect x="30" y="10" width="100" height="50" fill="url(#p)"/>`) });
  assert.ok(inkCount(label) > 1000);
});
