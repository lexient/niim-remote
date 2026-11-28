import assert from "node:assert/strict";
import { test } from "node:test";
import { geometry, parseProfile } from "../src/profile.js";
import { profile } from "./helpers.js";

test("the bundled profile is valid and gives the printable area", () => {
  const geo = geometry(profile);
  assert.deepEqual(geo.printableMm, [25.5, 11.6]);
  assert.deepEqual(geo.safe, { x0: 22, y0: 0, x1: 225, y1: 92 });
});

test("a missing field is reported by name", () => {
  const { dots_per_mm, ...incomplete } = profile;
  assert.equal(dots_per_mm, 8);
  assert.throws(() => parseProfile(incomplete), /dots_per_mm/);
});

test("an unknown print task is rejected", () => {
  assert.throws(() => parseProfile({ ...profile, print_task: "X9" }), /print_task/);
});

test("unknown fields are rejected so typos show up", () => {
  assert.throws(() => parseProfile({ ...profile, end_margin: 3 }), /end_margin/);
});

test("dots per mm scales the printable area", () => {
  const geo = geometry({ ...profile, dots_per_mm: 12 });
  assert.deepEqual(geo.printableMm, [17, 7.8]);
});
