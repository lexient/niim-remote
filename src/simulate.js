import { createCanvas } from "@napi-rs/canvas";
import { blackDots } from "./bitmap.js";

const SCALE = 4;
const DOT_SPREAD_PX = 0.35;
const INK_LEVEL = 0.35;
const INK_RAMP = 0.24;
const MARGIN_PX = 10;
const LINER_OVERHANG_PX = 6;
const CAP_HEIGHT_RATIO = 0.72;
const MIN_CAP_HEIGHT_MM = 1.2;
export const MIN_SVG_FONT_MM = 1.35;
const MAX_ONE_DOT_GAPS = 40;
const MAX_GREY_SHARE = 0.2;
const COLOURS = { table: "#c9c5bd", liner: "#ece6d8", sticker: "#fcfcfa", ink: [28, 26, 30] };

function onSticker(sticker, x, y) {
  const { x0, x1, y0, y1, corner_radius: r } = sticker;
  if (x < x0 || x >= x1 || y < y0 || y >= y1) return false;
  const nearestX = Math.min(Math.max(x, x0 + r), x1 - r);
  const nearestY = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - nearestX) ** 2 + (y - nearestY) ** 2 <= r * r;
}

function gaussianKernel(sigma) {
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) sum += kernel[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
  return { kernel: kernel.map((v) => v / sum), radius };
}

function blur(src, width, height, sigma) {
  const { kernel, radius } = gaussianKernel(sigma);
  const rows = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = 0;
      for (let i = -radius; i <= radius; i++) {
        const xx = x + i;
        if (xx >= 0 && xx < width) v += src[y * width + xx] * kernel[i + radius];
      }
      rows[y * width + x] = v;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = 0;
      for (let i = -radius; i <= radius; i++) {
        const yy = y + i;
        if (yy >= 0 && yy < height) v += rows[yy * width + x] * kernel[i + radius];
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

export function printWarnings(geo, label, black = blackDots(label.canvas)) {
  const { width, height, safe, sticker, dotsPerMm } = geo;
  const isBlack = (x, y) => x >= 0 && x < width && y >= 0 && y < height && black[y * width + x];
  let clipped = 0;
  let gaps = 0;
  let unsafe = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (black[y * width + x]) {
        if (!onSticker(sticker, x + 0.5, y + 0.5)) clipped++;
        else if (x < safe.x0 || x > safe.x1 || y < safe.y0 || y > safe.y1) unsafe++;
      } else if ((isBlack(x - 1, y) && isBlack(x + 1, y)) || (isBlack(x, y - 1) && isBlack(x, y + 1))) {
        gaps++;
      }
    }
  }
  const info = label.info;
  const warnings = [];
  if (clipped) warnings.push(`${clipped} dark pixels fall off the sticker and won't print.`);
  if (gaps > MAX_ONE_DOT_GAPS) {
    warnings.push(`${gaps} one-pixel gaps between dark areas; they narrow or close up in print, so fine detail may blur.`);
  }
  if (info.kind === "svg" && unsafe) {
    warnings.push(
      `${unsafe} dark pixels are outside the safe area (x ${safe.x0}-${safe.x1}, y ${safe.y0}-${safe.y1}); ` +
        "they sit close to the sticker edge and may be cut off.",
    );
  }
  const minSvgFontPx = MIN_SVG_FONT_MM * dotsPerMm;
  if (info.kind === "svg" && info.minFontPx < minSvgFontPx) {
    warnings.push(
      `Smallest font-size is ${info.minFontPx}; below about ${Math.ceil(minSvgFontPx)} text is hard to read on this printer.`,
    );
  }
  if (info.kind === "text") {
    const capMm = (info.fontPx * CAP_HEIGHT_RATIO) / dotsPerMm;
    if (capMm < MIN_CAP_HEIGHT_MM) {
      warnings.push(`Capital letters are only ${capMm.toFixed(1)} mm tall; this is hard to read. Use fewer words.`);
    }
  }
  if (info.kind === "image" && info.greyShare > MAX_GREY_SHARE) {
    warnings.push(
      `${Math.round(info.greyShare * 100)}% of the image is mid-grey; the printer has no grey, so those areas print solid black or blank.`,
    );
  }
  return warnings;
}

export function simulate(geo, label) {
  const { width, height, sticker, tabPx } = geo;
  const black = blackDots(label.canvas);
  const liner = {
    x0: sticker.x0 - tabPx,
    x1: sticker.x1,
    y0: sticker.y0 - LINER_OVERHANG_PX,
    y1: sticker.y1 + LINER_OVERHANG_PX,
  };
  const originX = liner.x0 - MARGIN_PX;
  const originY = liner.y0 - MARGIN_PX;
  const outWidth = Math.round((liner.x1 + MARGIN_PX - originX) * SCALE);
  const outHeight = Math.round((liner.y1 + MARGIN_PX - originY) * SCALE);
  const toOut = (v) => v * SCALE;

  const ink = new Float32Array(outWidth * outHeight);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!black[y * width + x]) continue;
      const left = Math.round((x - originX) * SCALE);
      const top = Math.round((y - originY) * SCALE);
      for (let row = top; row < top + SCALE; row++) ink.fill(1, row * outWidth + left, row * outWidth + left + SCALE);
    }
  }
  const spread = blur(ink, outWidth, outHeight, DOT_SPREAD_PX * SCALE);

  const out = createCanvas(outWidth, outHeight);
  const ctx = out.getContext("2d");
  ctx.fillStyle = COLOURS.table;
  ctx.fillRect(0, 0, outWidth, outHeight);
  ctx.fillStyle = COLOURS.liner;
  ctx.beginPath();
  ctx.roundRect(toOut(liner.x0 - originX), toOut(liner.y0 - originY), toOut(liner.x1 - liner.x0), toOut(liner.y1 - liner.y0), toOut(2));
  ctx.fill();
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.18)";
  ctx.shadowBlur = toOut(1.5);
  ctx.shadowOffsetY = toOut(0.4);
  ctx.fillStyle = COLOURS.sticker;
  ctx.beginPath();
  ctx.roundRect(
    toOut(sticker.x0 - originX),
    toOut(sticker.y0 - originY),
    toOut(sticker.x1 - sticker.x0),
    toOut(sticker.y1 - sticker.y0),
    toOut(sticker.corner_radius),
  );
  ctx.fill();
  ctx.restore();

  const img = ctx.getImageData(0, 0, outWidth, outHeight);
  const d = img.data;
  const start = INK_LEVEL - INK_RAMP / 2;
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const v = spread[y * outWidth + x];
      if (v < start) continue;
      if (!onSticker(sticker, x / SCALE + originX, y / SCALE + originY)) continue;
      const alpha = Math.min(1, (v - start) / INK_RAMP);
      const i = (y * outWidth + x) * 4;
      for (let c = 0; c < 3; c++) d[i + c] = Math.round(d[i + c] * (1 - alpha) + COLOURS.ink[c] * alpha);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: out, warnings: printWarnings(geo, label, black) };
}
