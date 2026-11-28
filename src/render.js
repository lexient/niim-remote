import { readFileSync, existsSync } from "node:fs";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import { renderSvgToCanvas } from "./svg.js";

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

function breakWord(ctx, word, maxWidth) {
  if (ctx.measureText(word).width <= maxWidth) return [word];
  for (let k = 2; k <= word.length; k++) {
    const n = Math.ceil(word.length / k);
    const parts = [];
    for (let i = 0; i < word.length; i += n) parts.push(word.slice(i, i + n));
    const hyphenated = parts.map((p, i) => (i < parts.length - 1 ? p + "-" : p));
    if (hyphenated.every((p) => ctx.measureText(p).width <= maxWidth)) return hyphenated;
  }
  return [...word];
}

function wrapLines(ctx, text, maxWidth, breakWords = false) {
  const out = [];
  for (const para of text.split(/\r?\n/)) {
    let words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    if (breakWords) words = words.flatMap((w) => breakWord(ctx, w, maxWidth));
    let line = words[0];
    for (const word of words.slice(1)) {
      const candidate = `${line} ${word}`;
      if (!line.endsWith("-") && ctx.measureText(candidate).width <= maxWidth) line = candidate;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

const MIN_UNBROKEN_PX = 20;

function fitText(ctx, text, family, maxW, maxH, breakWords) {
  for (let size = 72; size >= 8; size--) {
    ctx.font = `${size}px ${family}`;
    const lines = wrapLines(ctx, text, maxW, breakWords);
    const lineHeight = Math.round(size * 1.15);
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (widest <= maxW && lines.length * lineHeight - (lineHeight - size) <= maxH) {
      return { size, lines, lineHeight };
    }
  }
  ctx.font = `8px ${family}`;
  return { size: 8, lines: wrapLines(ctx, text, maxW, true), lineHeight: 9 };
}

function layoutText(ctx, text, family, maxW, maxH) {
  const whole = fitText(ctx, text, family, maxW, maxH, false);
  if (whole.size >= MIN_UNBROKEN_PX) return whole;
  const broken = fitText(ctx, text, family, maxW, maxH, true);
  return broken.size > whole.size ? broken : whole;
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
  threshold(canvas);
  canvas.meta = { kind: "text", fontPx: size, lines: lines.length };
  return canvas;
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
  const x = b.x0 + Math.floor((bw - w) / 2);
  const y = b.y0 + Math.floor((bh - h) / 2);
  ctx.drawImage(img, x, y, w, h);
  const greyShare = midGreyShare(ctx.getImageData(x, y, w, h).data);
  threshold(canvas, thresholdLevel);
  canvas.meta = { kind: "image", greyShare, scale };
  return canvas;
}

export function renderSvg(svg) {
  return renderSvgToCanvas(svg, W, H);
}

function midGreyShare(d) {
  let inked = 0;
  let grey = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    const g = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
    if (g < 240) inked++;
    if (g >= 60 && g < 200) grey++;
  }
  return inked ? grey / inked : 0;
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

const STICKER = profile.sticker_px ?? { x0: 8, x1: W, y0: -14, y1: H + 10, corner_radius: 12 };
const TAB_PX = profile.tab_px ?? 56;

function onSticker(x, y) {
  const { x0, x1, y0, y1, corner_radius: r } = STICKER;
  if (x < x0 || x >= x1 || y < y0 || y >= y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function gaussianKernel(sigma) {
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  return { k: k.map((v) => v / sum), r };
}

function blur(src, w, h, sigma) {
  const { k, r } = gaussianKernel(sigma);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) {
        const xx = x + i;
        if (xx >= 0 && xx < w) v += src[row + xx] * k[i + r];
      }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) {
        const yy = y + i;
        if (yy >= 0 && yy < h) v += tmp[yy * w + x] * k[i + r];
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

function printWarnings(canvas, black) {
  const warnings = [];
  let clipped = 0;
  let gaps = 0;
  let unsafe = 0;
  const b = safeBox();
  const at = (x, y) => x >= 0 && x < W && y >= 0 && y < H && black[y * W + x];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (black[y * W + x]) {
        if (!onSticker(x + 0.5, y + 0.5)) clipped++;
        else if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) unsafe++;
      } else if ((at(x - 1, y) && at(x + 1, y)) || (at(x, y - 1) && at(x, y + 1))) {
        gaps++;
      }
    }
  }
  if (clipped) warnings.push(`${clipped} dark pixels fall off the sticker and won't print.`);
  if (gaps > 40) {
    warnings.push(`${gaps} one-pixel gaps between dark areas; they narrow or close up in print, so fine detail may blur.`);
  }
  const m = canvas.meta ?? {};
  if (unsafe > 0 && m.kind === "svg") {
    warnings.push(
      `${unsafe} dark pixels are outside the safe area (x ${b.x0}-${b.x1}, y ${b.y0}-${b.y1}); they sit close to the sticker edge and may be cut off.`,
    );
  }
  if (m.kind === "svg" && m.minFontPx !== undefined && m.minFontPx < 11) {
    warnings.push(`Smallest font-size is ${m.minFontPx}; below about 11 text is hard to read on this printer.`);
  }
  if (m.kind === "text") {
    const capMm = (m.fontPx * 0.72) / 8;
    if (capMm < 1.2) warnings.push(`Capital letters are only ${capMm.toFixed(1)} mm tall; this is hard to read. Use fewer words.`);
  }
  if (m.kind === "image" && m.greyShare > 0.2) {
    warnings.push(`${Math.round(m.greyShare * 100)}% of the image is mid-grey; the printer has no grey, so those areas print solid black or blank.`);
  }
  return warnings;
}

export function renderRealistic(src, { scale = 4, spreadPx = 0.35, level = 0.35 } = {}) {
  const sd = src.getContext("2d").getImageData(0, 0, W, H).data;
  const black = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) black[i] = sd[i * 4] < 128 ? 1 : 0;

  const pad = 10;
  const liner = { x0: STICKER.x0 - TAB_PX, x1: STICKER.x1, y0: STICKER.y0 - 6, y1: STICKER.y1 + 6 };
  const ox = liner.x0 - pad;
  const oy = liner.y0 - pad;
  const ow = Math.round((liner.x1 + pad - ox) * scale);
  const oh = Math.round((liner.y1 + pad - oy) * scale);

  const ink = new Float32Array(ow * oh);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!black[y * W + x]) continue;
      const X0 = Math.round((x - ox) * scale);
      const Y0 = Math.round((y - oy) * scale);
      for (let yy = Y0; yy < Y0 + scale; yy++) ink.fill(1, yy * ow + X0, yy * ow + X0 + scale);
    }
  }
  const spread = blur(ink, ow, oh, spreadPx * scale);

  const out = createCanvas(ow, oh);
  const ctx = out.getContext("2d");
  const S = (v) => v * scale;
  ctx.fillStyle = "#c9c5bd";
  ctx.fillRect(0, 0, ow, oh);
  ctx.fillStyle = "#ece6d8";
  ctx.beginPath();
  ctx.roundRect(S(liner.x0 - ox), S(liner.y0 - oy), S(liner.x1 - liner.x0), S(liner.y1 - liner.y0), S(2));
  ctx.fill();
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.18)";
  ctx.shadowBlur = S(1.5);
  ctx.shadowOffsetY = S(0.4);
  ctx.fillStyle = "#fcfcfa";
  ctx.beginPath();
  ctx.roundRect(S(STICKER.x0 - ox), S(STICKER.y0 - oy), S(STICKER.x1 - STICKER.x0), S(STICKER.y1 - STICKER.y0), S(STICKER.corner_radius));
  ctx.fill();
  ctx.restore();

  const img = ctx.getImageData(0, 0, ow, oh);
  const d = img.data;
  const inkRGB = [28, 26, 30];
  for (let Y = 0; Y < oh; Y++) {
    for (let X = 0; X < ow; X++) {
      const v = spread[Y * ow + X];
      if (v < level - 0.12) continue;
      if (!onSticker(X / scale + ox, Y / scale + oy)) continue;
      const a = Math.min(1, (v - (level - 0.12)) / 0.24);
      const i = (Y * ow + X) * 4;
      for (let c = 0; c < 3; c++) d[i + c] = Math.round(d[i + c] * (1 - a) + inkRGB[c] * a);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: out, warnings: printWarnings(src, black) };
}

export function toPng(canvas) {
  return canvas.toBuffer("image/png");
}
