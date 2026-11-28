import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { toPng } from "./bitmap.js";
import { fontFamilies } from "./fonts.js";
import { labelFields, printFields } from "./labels.js";

const RECOMMENDED_FONT_MM = 1.5;

export function instructions(labels) {
  const { profile, geometry: geo } = labels;
  const { safe } = geo;
  const [length, width] = geo.printableMm;
  const dotMm = Math.round(1000 / geo.dotsPerMm) / 1000;
  const fontSize = Math.ceil(RECOMMENDED_FONT_MM * geo.dotsPerMm);
  return [
    `Prints ${profile.label_mm[0]} x ${profile.label_mm[1]} mm stickers (printable area about ${length} x ${width} mm) ` +
      "on a thermal label printer. Black only, no grey. " +
      "Every print uses a real label, so call preview first unless the request is clear. " +
      "Previews closely match real prints; fix anything listed under Warnings before printing.",
    "Simple labels: send text. It is centred, wrapped and sized to fill the label; 1-3 words or 2 short lines print largest.",
    "Layouts (icons, corners, several styles, tables, alignment): send svg. " +
      `Use viewBox="0 0 ${geo.width} ${geo.height}": one unit is one printer dot (${dotMm} mm), x runs along the label. ` +
      `Keep everything inside x ${safe.x0}-${safe.x1}, y ${safe.y0}-${safe.y1}. ` +
      `Fonts: font-family ${fontFamilies.join(", ")}, with font-weight="bold" and font-style="italic". ` +
      'Align with text-anchor="start|middle|end" (y is the baseline). SVG text does not wrap: break lines yourself. ' +
      'Icons: <icon name="carrot" x="24" y="4" size="32"/> places any Lucide icon (lucide.dev names); an unknown name returns suggestions. ' +
      `Use font-size ${fontSize} or more and lines at least 2 units thick; thin italic serif breaks up.`,
  ].join("\n\n");
}

function simulation(labels, label) {
  const { canvas, warnings } = labels.simulate(label);
  return [
    { type: "image", mimeType: "image/png", data: toPng(canvas).toString("base64") },
    { type: "text", text: warnings.length ? `Warnings:\n- ${warnings.join("\n- ")}` : "No print problems spotted." },
  ];
}

export function createMcpServer({ labels, printer, version }) {
  const server = new McpServer({ name: "niim-remote", version }, { instructions: instructions(labels) });

  server.registerTool(
    "preview",
    {
      description: "Show how a label will look when printed, without printing. Returns a picture of the sticker and any warnings.",
      inputSchema: labelFields,
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const label = await labels.render(labels.parseLabel(args));
      return { content: simulation(labels, label) };
    },
  );

  server.registerTool(
    "print",
    {
      description: "Print a label. Returns a picture of what was printed.",
      inputSchema: printFields(labels.maxCopies),
      annotations: { destructiveHint: false },
    },
    async (args) => {
      const { copies = 1, ...request } = labels.parsePrint(args);
      const label = await labels.render(request);
      const result = await printer.print(label, copies);
      return {
        content: [{ type: "text", text: `Printed ${result.printed} label(s) in ${result.seconds}s.` }, ...simulation(labels, label)],
      };
    },
  );

  server.registerTool(
    "printer_status",
    {
      description: "Battery, labels left on the roll, and whether the printer is reachable.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const status = await printer.status().catch((e) => ({ online: false, printer: printer.name(), error: e.message }));
      return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
    },
  );

  return server;
}

export async function handleMcp(req, res, body, options) {
  const server = createMcpServer(options);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
