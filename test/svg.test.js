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
  await assert.rejects(l.render({ svg: svg('<icon name="carot"/>') }), /unknown icon "carot".*carrot/);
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
    svg("<foreignObject><div xmlns='http://www.w3.org/1999/xhtml'>x</div></foreignObject>"),
    svg("<script>alert(1)</script>"),
    '<svg viewBox="0 0 240 96" onload="x()"/>',
    '<?xml-stylesheet href="http://example.com/a.css"?><svg viewBox="0 0 240 96"/>',
    svg("<g><rect/></svg>"),
    svg('<image xlink:href="file:///etc/passwd" width="9" height="9"/>'),
  ];
  for (const source of cases) await assert.rejects(l.render({ svg: source }), BadRequest, source);
});

test("local references are allowed", async () => {
  const body = '<defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="2" height="4"/></pattern></defs>';
  const label = await l.render({ svg: svg(`${body}<rect x="30" y="10" width="100" height="50" fill="url(#p)"/>`) });
  assert.ok(inkCount(label) > 1000);
});

test("common real-world forms are accepted", async () => {
  const sources = [
    svg('<defs><circle id="c" r="20"/></defs><use xlink:href="#c" x="80" y="48"/>'),
    `<?xml version="1.0" encoding="UTF-8"?>${svg('<rect x="40" y="20" width="60" height="40"/>')}`,
    svg('<text x="30" y="60" font-family="Sans" font-size="30">Fish &amp; chips</text>'),
  ];
  for (const source of sources) assert.ok(inkCount(await l.render({ svg: source })) > 200, source);
});

test("fonts and sizes in style elements and attributes are understood", async () => {
  const label = await l.render({
    svg: svg('<style>.big { font-family: Serif; font-size: 30px }</style><text class="big" x="30" y="60">Abc</text><text x="150" y="60" style="font-family: Mono; font-size: 14px">x</text>'),
  });
  assert.ok(inkCount(label) > 200);
  assert.equal(label.info.minFontPx, 14);
});
