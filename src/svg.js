import { readFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { luminance } from "./bitmap.js";
import { BadRequest } from "./errors.js";
import { realFamily } from "./fonts.js";

export const MAX_SVG_BYTES = 1024 * 1024;
const SUPERSAMPLE = 4;
const INK_COVERAGE = 0.4;
const LUCIDE_GRID = 24;

const lucide = JSON.parse(readFileSync(new URL("../assets/lucide.json", import.meta.url), "utf8"));

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

export function suggestIcons(query, limit = 8) {
  const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const words = slug.split("-").filter(Boolean);
  const scored = [];
  for (const [name, tags] of Object.entries(lucide.tags)) {
    let score = 0;
    if (name === slug) score += 100;
    if (name.includes(slug)) score += 20;
    const typos = editDistance(slug, name);
    if (typos <= 2) score += 15 - 5 * typos;
    for (const word of words) {
      if (name.split("-").includes(word)) score += 10;
      if (tags.includes(word)) score += 6;
      if (tags.some((tag) => tag.includes(word))) score += 2;
    }
    if (score) scored.push([score - name.length / 100, name]);
  }
  return scored
    .sort((a, b) => b[0] - a[0])
    .slice(0, limit)
    .map(([, name]) => name);
}

function attributes(source) {
  const out = {};
  for (const m of source.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = m[2] ?? m[3];
  return out;
}

function number(value, fallback) {
  return value === undefined || value === "" || Number.isNaN(Number(value)) ? fallback : Number(value);
}

function expandIcons(svg) {
  return svg.replace(/<icon\b([^>]*?)\/?>(?:\s*<\/icon>)?/g, (_, source) => {
    const attrs = attributes(source);
    const name = (attrs.name ?? "").trim();
    const body = lucide.icons[name];
    if (!body) {
      const similar = suggestIcons(name);
      throw new BadRequest(`unknown icon "${name}".${similar.length ? ` Similar: ${similar.join(", ")}` : ""}`);
    }
    const size = number(attrs.size, LUCIDE_GRID);
    return (
      `<g transform="translate(${number(attrs.x, 0)} ${number(attrs.y, 0)}) scale(${size / LUCIDE_GRID})" ` +
      `fill="none" stroke="#000" stroke-width="${number(attrs["stroke-width"], 2)}" ` +
      `stroke-linecap="round" stroke-linejoin="round">${body.replaceAll("currentColor", "#000")}</g>`
    );
  });
}

function mapFonts(svg) {
  const swap = (list) =>
    list
      .split(",")
      .map((name) => {
        const real = realFamily(name);
        return real ? `'${real}'` : name.trim();
      })
      .join(", ");
  return svg
    .replace(/font-family\s*=\s*"([^"]*)"/g, (_, v) => `font-family="${swap(v)}"`)
    .replace(/font-family\s*=\s*'([^']*)'/g, (_, v) => `font-family="${swap(v.replaceAll('"', "'"))}"`)
    .replace(/font-family\s*:\s*([^;"']+(?:'[^']*'[^;"']*)*)/g, (_, v) => `font-family: ${swap(v)}`);
}

function checkSafe(svg) {
  if (Buffer.byteLength(svg) > MAX_SVG_BYTES) throw new BadRequest("svg too large (max 1 MB)");
  if (!/<svg\b/.test(svg)) throw new BadRequest("not an svg document");
  if (/<!DOCTYPE|<!ENTITY/i.test(svg)) throw new BadRequest("svg may not contain DOCTYPE or ENTITY");
  for (const m of svg.matchAll(/(?:xlink:)?href\s*=\s*["']([^"']*)["']/g)) {
    if (!m[1].startsWith("#") && !m[1].startsWith("data:")) throw new BadRequest("svg links must be #fragments or data: URIs");
  }
  for (const m of svg.matchAll(/url\(\s*["']?([^"')\s]*)/gi)) {
    if (!m[1].startsWith("#") && !m[1].startsWith("data:")) throw new BadRequest("svg url() must point to #fragments or data: URIs");
  }
  if (/@import/i.test(svg)) throw new BadRequest("svg may not use @import");
}

function sizeRoot(svg, width, height) {
  return svg.replace(/<svg\b([^>]*?)(\/?)>/, (_, source, selfClosing) => {
    let attrs = source.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/g, "");
    if (!/\sviewBox\s*=/.test(attrs)) attrs += ` viewBox="0 0 ${width} ${height}"`;
    if (!/\sxmlns\s*=/.test(attrs)) attrs += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${attrs} width="${width * SUPERSAMPLE}" height="${height * SUPERSAMPLE}"${selfClosing}>`;
  });
}

function smallestFontSize(svg) {
  const sizes = [...svg.matchAll(/font-size\s*[=:]\s*["']?\s*([\d.]+)/g)].map((m) => Number(m[1]));
  return sizes.length ? Math.min(...sizes) : undefined;
}

function downsample(rgba, width, height) {
  const out = createCanvas(width, height);
  const ctx = out.getContext("2d");
  const img = ctx.createImageData(width, height);
  const d = img.data;
  const rowStride = width * SUPERSAMPLE;
  const cutoff = 255 * (1 - INK_COVERAGE);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        let i = ((y * SUPERSAMPLE + sy) * rowStride + x * SUPERSAMPLE) * 4;
        for (let sx = 0; sx < SUPERSAMPLE; sx++, i += 4) sum += luminance(rgba, i);
      }
      const o = (y * width + x) * 4;
      d[o] = d[o + 1] = d[o + 2] = sum / SUPERSAMPLE ** 2 < cutoff ? 0 : 255;
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

export async function renderSvg(geo, source) {
  const svg = String(source);
  checkSafe(svg);
  const prepared = sizeRoot(mapFonts(expandIcons(svg)), geo.width, geo.height);
  let img;
  try {
    img = await loadImage(Buffer.from(prepared));
  } catch (e) {
    throw new BadRequest(`could not render svg: ${e.message}`);
  }
  const bigWidth = geo.width * SUPERSAMPLE;
  const bigHeight = geo.height * SUPERSAMPLE;
  const big = createCanvas(bigWidth, bigHeight);
  const ctx = big.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, bigWidth, bigHeight);
  ctx.drawImage(img, 0, 0, bigWidth, bigHeight);
  const canvas = downsample(ctx.getImageData(0, 0, bigWidth, bigHeight).data, geo.width, geo.height);
  return { canvas, info: { kind: "svg", minFontPx: smallestFontSize(prepared) } };
}
