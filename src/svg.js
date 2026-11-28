import { readFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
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

const SVG_NS = "http://www.w3.org/2000/svg";
const ELEMENTS = new Set([
  "svg", "g", "defs", "symbol", "use", "title", "desc", "metadata", "style",
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "image",
  "text", "tspan", "textPath",
  "linearGradient", "radialGradient", "stop", "pattern", "clipPath", "mask", "marker",
]);
const XLINK_NS = "http://www.w3.org/1999/xlink";
const LINK_ATTRIBUTES = new Set(["href", "xlink:href"]);

function parse(source) {
  const parser = new DOMParser({
    xmlns: { xlink: XLINK_NS },
    onError(level, message) {
      if (level !== "warning") throw new BadRequest(`could not parse svg: ${message}`);
    },
  });
  try {
    return parser.parseFromString(source, "image/svg+xml");
  } catch (e) {
    throw e instanceof BadRequest ? e : new BadRequest(`could not parse svg: ${e.message}`);
  }
}

function number(value, fallback) {
  return value === null || value === "" || Number.isNaN(Number(value)) ? fallback : Number(value);
}

function isLocal(target) {
  return target.startsWith("#") || target.startsWith("data:");
}

function checkCss(css) {
  if (/@import/i.test(css)) throw new BadRequest("svg may not use @import");
  for (const m of css.matchAll(/url\(\s*["']?([^"')\s]*)/gi)) {
    if (!isLocal(m[1])) throw new BadRequest("svg url() must point to #fragments or data: URIs");
  }
}

function expandIcon(doc, icon) {
  const name = (icon.getAttribute("name") ?? "").trim();
  const body = lucide.icons[name];
  if (!body) {
    const similar = suggestIcons(name);
    throw new BadRequest(`unknown icon "${name}".${similar.length ? ` Similar: ${similar.join(", ")}` : ""}`);
  }
  const size = number(icon.getAttribute("size"), LUCIDE_GRID);
  const x = number(icon.getAttribute("x"), 0);
  const y = number(icon.getAttribute("y"), 0);
  const strokeWidth = number(icon.getAttribute("stroke-width"), 2);
  const group = parse(
    `<g xmlns="${SVG_NS}" transform="translate(${x} ${y}) scale(${size / LUCIDE_GRID})" fill="none" stroke="#000" ` +
      `stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${body.replaceAll("currentColor", "#000")}</g>`,
  ).documentElement;
  icon.parentNode.replaceChild(doc.importNode(group, true), icon);
}

function swapFamilies(list) {
  return list
    .split(",")
    .map((name) => {
      const real = realFamily(name);
      return real ? `'${real}'` : name.trim();
    })
    .join(", ");
}

function mapCssFonts(css) {
  return css.replace(/font-family\s*:\s*([^;}]+)/g, (_, list) => `font-family: ${swapFamilies(list)}`);
}

function cssFontSizes(css) {
  return [...css.matchAll(/font-size\s*:\s*([\d.]+)/g)].map((m) => Number(m[1]));
}

function walk(node, visit) {
  visit(node);
  for (const child of Array.from(node.childNodes)) walk(child, visit);
}

function sanitise(doc) {
  const fontSizes = [];
  walk(doc, (node) => {
    if (node.nodeType === node.PROCESSING_INSTRUCTION_NODE && node.target !== "xml") {
      throw new BadRequest("svg may not contain processing instructions");
    }
    if (node.nodeType !== node.ELEMENT_NODE) return;
    if (node.namespaceURI !== SVG_NS || !ELEMENTS.has(node.localName)) {
      throw new BadRequest(`svg element <${node.nodeName}> is not supported`);
    }
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name;
      if (/^on/i.test(name)) throw new BadRequest(`svg event attribute ${name} is not allowed`);
      if (LINK_ATTRIBUTES.has(name) && !isLocal(attr.value.trim())) throw new BadRequest("svg links must be #fragments or data: URIs");
      checkCss(attr.value);
      if (name === "font-family") node.setAttribute(name, swapFamilies(attr.value));
      if (name === "style") node.setAttribute(name, mapCssFonts(attr.value));
      if (name === "font-size" && !Number.isNaN(parseFloat(attr.value))) fontSizes.push(parseFloat(attr.value));
      if (name === "style") fontSizes.push(...cssFontSizes(attr.value));
    }
    if (node.localName === "style") {
      const css = node.textContent;
      checkCss(css);
      fontSizes.push(...cssFontSizes(css));
      while (node.firstChild) node.removeChild(node.firstChild);
      node.appendChild(node.ownerDocument.createTextNode(mapCssFonts(css)));
    }
  });
  return fontSizes.length ? Math.min(...fontSizes) : undefined;
}

function prepare(source, width, height) {
  if (Buffer.byteLength(source) > MAX_SVG_BYTES) throw new BadRequest("svg too large (max 1 MB)");
  const doc = parse(source);
  if (doc.doctype) throw new BadRequest("svg may not contain DOCTYPE or ENTITY");
  const root = doc.documentElement;
  if (!root || root.localName !== "svg") throw new BadRequest("not an svg document");
  for (const icon of Array.from(root.getElementsByTagName("icon"))) expandIcon(doc, icon);
  const minFontPx = sanitise(doc);
  if (!root.hasAttribute("viewBox")) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  root.setAttribute("xmlns", SVG_NS);
  root.setAttribute("width", String(width * SUPERSAMPLE));
  root.setAttribute("height", String(height * SUPERSAMPLE));
  return { svg: new XMLSerializer().serializeToString(doc), minFontPx };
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
  const { svg, minFontPx } = prepare(String(source), geo.width, geo.height);
  let img;
  try {
    img = await loadImage(Buffer.from(svg));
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
  return { canvas, info: { kind: "svg", minFontPx } };
}
