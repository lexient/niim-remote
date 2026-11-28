import { GlobalFonts } from "@napi-rs/canvas";

const CANDIDATES = {
  Sans: ["Liberation Sans", "Arial", "Helvetica"],
  Serif: ["Liberation Serif", "Times New Roman"],
  Mono: ["Liberation Mono", "Courier New"],
  Condensed: ["Liberation Sans Narrow", "Arial Narrow"],
};

const installed = new Set(GlobalFonts.families.map((f) => f.family));
const resolved = new Map();
for (const [name, list] of Object.entries(CANDIDATES)) {
  const real = list.find((family) => installed.has(family));
  if (real) resolved.set(name.toLowerCase(), real);
}

export const fontFamilies = Object.keys(CANDIDATES).filter((name) => resolved.has(name.toLowerCase()));

export function realFamily(name) {
  return resolved.get(name.trim().replace(/^["']|["']$/g, "").toLowerCase());
}

export function cssFont(sizePx, { bold = false, family = "Sans" } = {}) {
  return `${bold ? "bold " : ""}${sizePx}px "${realFamily(family) ?? "sans-serif"}"`;
}
