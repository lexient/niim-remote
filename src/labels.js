import { z } from "zod";
import { BadRequest } from "./errors.js";
import { renderImage } from "./image.js";
import { geometry } from "./profile.js";
import { simulate } from "./simulate.js";
import { MAX_SVG_BYTES, renderSvg } from "./svg.js";
import { renderProof, renderText } from "./text.js";

const MAX_TEXT_CHARS = 500;

export const labelFields = {
  text: z.string().max(MAX_TEXT_CHARS).optional().describe('Label text; "\\n" starts a new line. Long text wraps and shrinks to fit.'),
  svg: z.string().max(MAX_SVG_BYTES).optional().describe("Instead of text: an SVG layout on the printer's dot grid"),
  image: z.string().optional().describe("Instead of text: a base64 PNG, JPEG, WebP or GIF, scaled to fit"),
  border: z.boolean().optional().describe("Draw a box around the text"),
  bold: z.boolean().optional().describe("Bold text"),
};

export function printFields(maxCopies) {
  return { ...labelFields, copies: z.number().int().min(1).max(maxCopies).optional().describe("Number of labels, default 1") };
}

function validate(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequest(z.prettifyError(result.error));
  const request = result.data;
  const given = ["text", "svg", "image"].filter((key) => (key === "text" ? request.text?.trim() : request[key]));
  if (given.length !== 1) throw new BadRequest('send exactly one of "text", "svg" or "image"');
  return request;
}

function decodeBase64(value) {
  return Buffer.from(value.replace(/^data:[^,]*,/, ""), "base64");
}

export function createLabels(profile, { maxCopies }) {
  const geo = geometry(profile);
  const labelSchema = z.object(labelFields).strict();
  const printSchema = z.object(printFields(maxCopies)).strict();

  return {
    profile,
    geometry: geo,
    maxCopies,
    parseLabel: (input) => validate(labelSchema, input),
    parsePrint: (input) => validate(printSchema, input),
    async render({ text, svg, image, border, bold }) {
      if (svg) return renderSvg(geo, svg);
      if (image) return renderImage(geo, decodeBase64(image));
      return renderText(geo, text, { border, bold });
    },
    proof: () => renderProof(geo, profile),
    simulate: (label) => simulate(geo, label),
  };
}
