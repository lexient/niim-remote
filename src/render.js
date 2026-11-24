import { readFileSync, existsSync } from "node:fs";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";

const profilePath = process.env.PROFILE ?? new URL("../profile.json", import.meta.url).pathname;
export const profile = JSON.parse(readFileSync(profilePath, "utf8"));
const [W, H] = profile.image_px;

const FONT_CANDIDATES = [
  process.env.FONT_PATH,
  "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
].filter(Boolean);
const BOLD_CANDIDATES = [
  process.env.FONT_BOLD_PATH,
  "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
].filter(Boolean);
for (const [family, list] of [["LabelSans", FONT_CANDIDATES], ["LabelSansBold", BOLD_CANDIDATES]]) {
  const path = list.find((p) => existsSync(p));
  if (path) GlobalFonts.registerFromPath(path, family);
}

export function safeBox() {
  const m = profile.end_margin_px;
  const o = profile.offset_px;
  return { x0: m + o, y0: profile.top_margin_px, x1: W - 1 - m + o, y1: H - 1 - profile.bottom_margin_px };
}

function blankCanvas() {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  return { canvas, ctx };
}

function threshold(canvas, level = 128) {
  const ctx = canvas.getContext("2d");
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    const gray = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
    const v = gray < level ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const para of text.split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      const candidate = `${line} ${word}`;
      if (ctx.measureText(candidate).width <= maxWidth) line = candidate;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

function layoutText(ctx, text, family, maxW, maxH) {
  for (let size = 72; size >= 8; size--) {
    ctx.font = `${size}px ${family}`;
    const lines = wrapLines(ctx, text, maxW);
    const lineHeight = Math.round(size * 1.15);
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (widest <= maxW && lines.length * lineHeight - (lineHeight - size) <= maxH) {
      return { size, lines, lineHeight };
    }
  }
  ctx.font = `8px ${family}`;
  return { size: 8, lines: wrapLines(ctx, text, maxW), lineHeight: 9 };
}

export function renderText(text, { border = false, bold = false } = {}) {
  if (!text || !text.trim()) throw new Error("text is empty");
  const { canvas, ctx } = blankCanvas();
  const b = safeBox();
  let pad = 0;
  if (border) {
    ctx.lineWidth = 2;
    ctx.strokeRect(b.x0 + 1, b.y0 + 1, b.x1 - b.x0 - 1, b.y1 - b.y0 - 1);
    pad = 6;
  }
  const family = bold ? "LabelSansBold" : "LabelSans";
  const maxW = b.x1 - b.x0 + 1 - 2 * pad;
  const maxH = b.y1 - b.y0 + 1 - 2 * pad;
  const { size, lines, lineHeight } = layoutText(ctx, text.trim(), family, maxW, maxH);
  ctx.font = `${size}px ${family}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const cx = (b.x0 + b.x1 + 1) / 2;
  const cy = (b.y0 + b.y1 + 1) / 2;
  const top = cy - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, i) => ctx.fillText(line, cx, top + i * lineHeight));
  return threshold(canvas);
}

export async function renderImage(bytes, { thresholdLevel = 128 } = {}) {
  const img = await loadImage(Buffer.from(bytes));
  const { canvas, ctx } = blankCanvas();
  const b = safeBox();
  const bw = b.x1 - b.x0 + 1;
  const bh = b.y1 - b.y0 + 1;
  const scale = Math.min(bw / img.width, bh / img.height);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  ctx.drawImage(img, b.x0 + Math.floor((bw - w) / 2), b.y0 + Math.floor((bh - h) / 2), w, h);
  return threshold(canvas, thresholdLevel);
}

export function renderProof() {
  const { canvas, ctx } = blankCanvas();
  const b = safeBox();
  ctx.lineWidth = 2;
  ctx.strokeRect(b.x0 + 1, b.y0 + 1, b.x1 - b.x0 - 1, b.y1 - b.y0 - 1);
  const cx = (b.x0 + b.x1 + 1) / 2;
  const cy = (b.y0 + b.y1 + 1) / 2;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "30px LabelSans";
  ctx.fillText("Sample", cx, cy - 10);
  ctx.font = "11px LabelSans";
  const p = profile;
  ctx.fillText(
    `off ${p.offset_px >= 0 ? "+" : ""}${p.offset_px}  end ${p.end_margin_px}  top ${p.top_margin_px}  bot ${p.bottom_margin_px}  d${p.density}`,
    cx,
    cy + 24,
  );
  return threshold(canvas);
}

export function toPng(canvas) {
  return canvas.toBuffer("image/png");
}
