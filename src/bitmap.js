import { createCanvas } from "@napi-rs/canvas";

export function luminance(rgba, i) {
  const alpha = rgba[i + 3] / 255;
  return (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * alpha + 255 * (1 - alpha);
}

export function blankCanvas(width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  return { canvas, ctx };
}

export function toMono(canvas, level = 128) {
  const ctx = canvas.getContext("2d");
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i + 1] = d[i + 2] = luminance(d, i) < level ? 0 : 255;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function blackDots(canvas) {
  const { width, height } = canvas;
  const d = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const black = new Uint8Array(width * height);
  for (let i = 0; i < black.length; i++) black[i] = d[i * 4] < 128 ? 1 : 0;
  return black;
}

export function toPng(canvas) {
  return canvas.toBuffer("image/png");
}
