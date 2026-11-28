import { readFileSync, existsSync } from "node:fs";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";

const FAMILIES = {
  Sans: ["Liberation Sans", "Arial"],
  Serif: ["Liberation Serif", "Times New Roman"],
  Mono: ["Liberation Mono", "Courier New"],
  Condensed: ["Liberation Sans Narrow", "Arial Narrow"],
};
const installed = new Set(GlobalFonts.families.map((f) => f.family));
const fontMap = {};
for (const [name, candidates] of Object.entries(FAMILIES)) {
  const real = candidates.find((c) => installed.has(c));
  if (real) fontMap[name.toLowerCase()] = real;
}
export const fontFamilies = Object.keys(FAMILIES).filter((n) => fontMap[n.toLowerCase()]);

function mapFonts(svg) {
  const swap = (list) =>
    list
      .split(",")
      .map((f) => {
        const real = fontMap[f.trim().replace(/^["']|["']$/g, "").toLowerCase()];
        return real ? `'${real}'` : f.trim();
      })
      .join(", ");
  return svg
    .replace(/font-family\s*=\s*"([^"]*)"/g, (_, v) => `font-family="${swap(v)}"`)
    .replace(/font-family\s*=\s*'([^']*)'/g, (_, v) => `font-family="${swap(v.replaceAll('"', "'"))}"`)
    .replace(/font-family\s*:\s*([^;"']+(?:'[^']*'[^;"']*)*)/g, (_, v) => `font-family: ${swap(v)}`);
}

const lucide = JSON.parse(readFileSync(new URL("../assets/lucide.json", import.meta.url), "utf8"));

export function suggestIcons(query, n = 8) {
  const q = query.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const words = q.split("-").filter(Boolean);
  const scored = [];
  for (const [name, tags] of Object.entries(lucide.tags)) {
    let score = 0;
    if (name === q) score += 100;
    if (name.includes(q)) score += 20;
    for (const w of words) {
      if (name.split("-").includes(w)) score += 10;
      if (tags.includes(w)) score += 6;
      if (tags.some((t) => t.includes(w))) score += 2;
    }
    if (score) scored.push([score - name.length / 100, name]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, n).map(([, name]) => name);
}

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = m[2] ?? m[3];
  return out;
}

const num = (v, d) => (v === undefined || v === "" || Number.isNaN(Number(v)) ? d : Number(v));

function expandIcons(svg) {
  return svg.replace(/<icon\b([^>]*?)\/?>(?:\s*<\/icon>)?/g, (_, raw) => {
    const a = attrs(raw);
    const name = (a.name ?? "").trim();
    const inner = lucide.icons[name];
    if (!inner) {
      const like = suggestIcons(name);
      throw Object.assign(new Error(`unknown icon "${name}".${like.length ? ` Similar: ${like.join(", ")}` : ""}`), { status: 400 });
    }
    const size = num(a.size, 24);
    return (
      `<g transform="translate(${num(a.x, 0)} ${num(a.y, 0)}) scale(${size / 24})" fill="none" stroke="#000" ` +
      `stroke-width="${num(a["stroke-width"], 2)}" stroke-linecap="round" stroke-linejoin="round">` +
      inner.replaceAll("currentColor", "#000") +
      "</g>"
    );
  });
}

const SS = 4;
const MAX_SVG = 1024 * 1024;

function check(svg) {
  if (svg.length > MAX_SVG) throw Object.assign(new Error("svg too large (max 1 MB)"), { status: 400 });
  if (/<!DOCTYPE|<!ENTITY/i.test(svg)) throw Object.assign(new Error("svg may not contain DOCTYPE or ENTITY"), { status: 400 });
  for (const m of svg.matchAll(/(?:xlink:)?href\s*=\s*["']([^"']*)["']/g)) {
    if (!m[1].startsWith("#") && !m[1].startsWith("data:")) {
      throw Object.assign(new Error("svg links must be #fragments or data: URIs"), { status: 400 });
    }
  }
  if (!/<svg\b/.test(svg)) throw Object.assign(new Error("not an svg document"), { status: 400 });
}

function sizeRoot(svg, W, H) {
  return svg.replace(/<svg\b([^>]*)>/, (_, raw) => {
    let a = raw.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/g, "");
    if (!/\sviewBox\s*=/.test(a)) a += ` viewBox="0 0 ${W} ${H}"`;
    if (!/\sxmlns\s*=/.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${a} width="${W * SS}" height="${H * SS}">`;
  });
}

function fontSizes(svg) {
  const sizes = [];
  for (const m of svg.matchAll(/font-size\s*[=:]\s*["']?\s*([\d.]+)/g)) sizes.push(Number(m[1]));
  return sizes;
}

export async function renderSvgToCanvas(svgText, W, H) {
  let svg = String(svgText);
  check(svg);
  svg = sizeRoot(mapFonts(expandIcons(svg)), W, H);
  let img;
  try {
    img = await loadImage(Buffer.from(svg));
  } catch (e) {
    throw Object.assign(new Error(`could not render svg: ${e.message}`), { status: 400 });
  }
  const big = createCanvas(W * SS, H * SS);
  const bctx = big.getContext("2d");
  bctx.fillStyle = "#fff";
  bctx.fillRect(0, 0, W * SS, H * SS);
  bctx.drawImage(img, 0, 0, W * SS, H * SS);
  const src = bctx.getImageData(0, 0, W * SS, H * SS).data;

  const out = createCanvas(W, H);
  const ctx = out.getContext("2d");
  const dst = ctx.createImageData(W, H);
  const d = dst.data;
  const cut = 255 * 0.6;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let yy = 0; yy < SS; yy++) {
        let i = ((y * SS + yy) * W * SS + x * SS) * 4;
        for (let xx = 0; xx < SS; xx++, i += 4) {
          const a = src[i + 3] / 255;
          sum += (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) * a + 255 * (1 - a);
        }
      }
      const v = sum / (SS * SS) < cut ? 0 : 255;
      const o = (y * W + x) * 4;
      d[o] = d[o + 1] = d[o + 2] = v;
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(dst, 0, 0);
  const sizes = fontSizes(svg);
  out.meta = { kind: "svg", minFontPx: sizes.length ? Math.min(...sizes) : undefined };
  return out;
}
