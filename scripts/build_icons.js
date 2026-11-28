import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = dirname(require.resolve("lucide-static/package.json"));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const tags = JSON.parse(readFileSync(join(root, "tags.json"), "utf8"));
const assets = new URL("../assets/", import.meta.url);

const icons = {};
for (const file of readdirSync(join(root, "icons")).sort()) {
  if (!file.endsWith(".svg")) continue;
  const svg = readFileSync(join(root, "icons", file), "utf8");
  const body = svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>"));
  icons[file.slice(0, -4)] = body.replace(/\s*\n\s*/g, "").trim();
}
const iconTags = Object.fromEntries(Object.keys(icons).map((name) => [name, tags[name] ?? []]));

writeFileSync(
  new URL("lucide.json", assets),
  JSON.stringify({ version, license: "ISC (lucide-static), see LUCIDE-LICENSE", icons, tags: iconTags }),
);
copyFileSync(join(root, "LICENSE"), new URL("LUCIDE-LICENSE", assets));
console.log(`wrote ${Object.keys(icons).length} icons from lucide-static ${version}`);
