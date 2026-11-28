import { loadImage } from "@napi-rs/canvas";
import { blankCanvas, luminance, toMono } from "./bitmap.js";
import { BadRequest } from "./errors.js";

const INKED_BELOW = 240;
const GREY_FROM = 60;
const GREY_BELOW = 200;

function midGreyShare(rgba) {
  let inked = 0;
  let grey = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const level = luminance(rgba, i);
    if (level < INKED_BELOW) inked++;
    if (level >= GREY_FROM && level < GREY_BELOW) grey++;
  }
  return inked ? grey / inked : 0;
}

export async function renderImage(geo, bytes) {
  let img;
  try {
    img = await loadImage(Buffer.from(bytes));
  } catch (e) {
    throw new BadRequest(`could not read image: ${e.message}`);
  }
  const { canvas, ctx } = blankCanvas(geo.width, geo.height);
  const box = geo.safe;
  const boxWidth = box.x1 - box.x0 + 1;
  const boxHeight = box.y1 - box.y0 + 1;
  const scale = Math.min(boxWidth / img.width, boxHeight / img.height);
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const x = box.x0 + Math.floor((boxWidth - width) / 2);
  const y = box.y0 + Math.floor((boxHeight - height) / 2);
  ctx.drawImage(img, x, y, width, height);
  const greyShare = midGreyShare(ctx.getImageData(x, y, width, height).data);
  toMono(canvas);
  return { canvas, info: { kind: "image", greyShare } };
}
