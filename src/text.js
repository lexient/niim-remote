import { blankCanvas, toMono } from "./bitmap.js";
import { cssFont } from "./fonts.js";

const LARGEST_FONT_PX = 72;
const SMALLEST_FONT_PX = 8;
const LINE_HEIGHT = 1.15;
const KEEP_WORDS_WHOLE_DOWN_TO_PX = 20;
const BORDER_WIDTH_PX = 2;
const BORDER_PADDING_PX = 6;

function splitWord(ctx, word, maxWidth) {
  if (ctx.measureText(word).width <= maxWidth) return [word];
  for (let pieces = 2; pieces <= word.length; pieces++) {
    const size = Math.ceil(word.length / pieces);
    const parts = [];
    for (let i = 0; i < word.length; i += size) parts.push(word.slice(i, i + size));
    const hyphenated = parts.map((part, i) => (i < parts.length - 1 ? `${part}-` : part));
    if (hyphenated.every((part) => ctx.measureText(part).width <= maxWidth)) return hyphenated;
  }
  return [...word];
}

function wrapLines(ctx, text, maxWidth, splitLongWords) {
  const lines = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    if (splitLongWords) words = words.flatMap((word) => splitWord(ctx, word, maxWidth));
    let line = words[0];
    for (const word of words.slice(1)) {
      const joined = `${line} ${word}`;
      if (!line.endsWith("-") && ctx.measureText(joined).width <= maxWidth) {
        line = joined;
      } else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

function fit(ctx, text, bold, maxWidth, maxHeight, splitLongWords) {
  for (let size = LARGEST_FONT_PX; size >= SMALLEST_FONT_PX; size--) {
    ctx.font = cssFont(size, { bold });
    const lines = wrapLines(ctx, text, maxWidth, splitLongWords);
    const lineHeight = Math.round(size * LINE_HEIGHT);
    const widest = Math.max(...lines.map((line) => ctx.measureText(line).width));
    const height = lines.length * lineHeight - (lineHeight - size);
    if (widest <= maxWidth && height <= maxHeight) return { size, lines, lineHeight };
  }
  ctx.font = cssFont(SMALLEST_FONT_PX, { bold });
  return {
    size: SMALLEST_FONT_PX,
    lines: wrapLines(ctx, text, maxWidth, true),
    lineHeight: Math.round(SMALLEST_FONT_PX * LINE_HEIGHT),
  };
}

function layout(ctx, text, bold, maxWidth, maxHeight) {
  const whole = fit(ctx, text, bold, maxWidth, maxHeight, false);
  if (whole.size >= KEEP_WORDS_WHOLE_DOWN_TO_PX) return whole;
  const split = fit(ctx, text, bold, maxWidth, maxHeight, true);
  return split.size > whole.size ? split : whole;
}

export function drawBorder(ctx, box) {
  ctx.lineWidth = BORDER_WIDTH_PX;
  const inset = BORDER_WIDTH_PX / 2;
  ctx.strokeRect(box.x0 + inset, box.y0 + inset, box.x1 - box.x0 + 1 - BORDER_WIDTH_PX, box.y1 - box.y0 + 1 - BORDER_WIDTH_PX);
}

export function renderText(geo, text, { border = false, bold = false } = {}) {
  const { canvas, ctx } = blankCanvas(geo.width, geo.height);
  const box = geo.safe;
  const padding = border ? BORDER_PADDING_PX : 0;
  if (border) drawBorder(ctx, box);
  const maxWidth = box.x1 - box.x0 + 1 - 2 * padding;
  const maxHeight = box.y1 - box.y0 + 1 - 2 * padding;
  const { size, lines, lineHeight } = layout(ctx, text.trim(), bold, maxWidth, maxHeight);
  ctx.font = cssFont(size, { bold });
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const centreX = (box.x0 + box.x1 + 1) / 2;
  const centreY = (box.y0 + box.y1 + 1) / 2;
  const top = centreY - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, i) => ctx.fillText(line, centreX, top + i * lineHeight));
  toMono(canvas);
  return { canvas, info: { kind: "text", fontPx: size, lines: lines.length } };
}

export function renderProof(geo, profile) {
  const { canvas, ctx } = blankCanvas(geo.width, geo.height);
  const box = geo.safe;
  drawBorder(ctx, box);
  const centreX = (box.x0 + box.x1 + 1) / 2;
  const centreY = (box.y0 + box.y1 + 1) / 2;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = cssFont(30);
  ctx.fillText("Sample", centreX, centreY - 10);
  ctx.font = cssFont(11);
  const sign = profile.offset_px >= 0 ? "+" : "";
  ctx.fillText(
    `off ${sign}${profile.offset_px}  end ${profile.end_margin_px}  top ${profile.top_margin_px}  bot ${profile.bottom_margin_px}  d${profile.density}`,
    centreX,
    centreY + 24,
  );
  toMono(canvas);
  return { canvas, info: { kind: "proof" } };
}
