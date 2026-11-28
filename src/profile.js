import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { z } from "zod";

const { printTaskNames } = createRequire(import.meta.url)("@mmote/niimbluelib");

const dots = z.number().int();

export const Profile = z
  .object({
    print_task: z.enum(printTaskNames),
    print_direction: z.enum(["left", "top"]),
    density: z.number().int().min(1).max(5),
    dots_per_mm: z.number().positive(),
    label_mm: z.tuple([z.number().positive(), z.number().positive()]),
    image_px: z.tuple([dots.positive(), dots.positive()]),
    offset_px: dots,
    end_margin_px: dots.min(0),
    top_margin_px: dots.min(0),
    bottom_margin_px: dots.min(0),
    sticker_px: z.object({
      x0: z.number(),
      x1: z.number(),
      y0: z.number(),
      y1: z.number(),
      corner_radius: z.number().min(0),
    }),
    tab_px: z.number().min(0),
  })
  .strict();

export function parseProfile(data, source = "profile") {
  const result = Profile.safeParse(data);
  if (!result.success) throw new Error(`${source} is invalid:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function loadProfile(path) {
  return parseProfile(JSON.parse(readFileSync(path, "utf8")), path);
}

const round1 = (n) => Math.round(n * 10) / 10;

export function geometry(profile) {
  const [width, height] = profile.image_px;
  const margin = profile.end_margin_px;
  const shift = profile.offset_px;
  const safe = {
    x0: margin + shift,
    y0: profile.top_margin_px,
    x1: width - 1 - margin + shift,
    y1: height - 1 - profile.bottom_margin_px,
  };
  const mm = (px) => round1(px / profile.dots_per_mm);
  return {
    width,
    height,
    dotsPerMm: profile.dots_per_mm,
    safe,
    printableMm: [mm(safe.x1 - safe.x0 + 1), mm(safe.y1 - safe.y0 + 1)],
    sticker: profile.sticker_px,
    tabPx: profile.tab_px,
  };
}
