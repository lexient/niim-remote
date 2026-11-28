import { readFileSync } from "node:fs";
import http from "node:http";
import { toPng } from "./bitmap.js";
import { BadRequest, HttpError, NotFound, PayloadTooLarge } from "./errors.js";
import { fontFamilies } from "./fonts.js";
import { printFields } from "./labels.js";
import { handleMcp } from "./mcp.js";

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const PAGE = readFileSync(new URL("../public/index.html", import.meta.url));

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new PayloadTooLarge("body too large (max 10 MB)"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res, status, body, type = "application/json", headers = {}) {
  const data = type === "application/json" ? `${JSON.stringify(body, null, 2)}\n` : body;
  res.writeHead(status, { "Content-Type": type, "Access-Control-Allow-Origin": "*", ...headers });
  res.end(data);
}

function contentType(req) {
  return (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8") || "{}");
  } catch {
    throw new BadRequest("invalid JSON");
  }
}

const FLAGS = new Set(["border", "bold", "realistic"]);
const truthy = (v) => ["1", "true", "yes", "on"].includes(v.toLowerCase());

function queryInput(url) {
  const input = {};
  for (const [key, value] of url.searchParams) {
    if (FLAGS.has(key)) input[key] = truthy(value);
    else if (key === "copies") input[key] = Number(value);
    else input[key] = value;
  }
  return input;
}

async function labelInput(req, url) {
  const input = queryInput(url);
  if (req.method !== "POST") return input;
  const body = await readBody(req);
  const type = contentType(req);
  if (type === "application/json") return { ...input, ...parseJson(body) };
  if (type === "image/svg+xml") return { ...input, svg: body.toString("utf8") };
  if (type.startsWith("image/") || type === "application/octet-stream") return { ...input, image: body.toString("base64") };
  if (body.length) return { ...input, text: body.toString("utf8") };
  return input;
}

export function createHttpServer({ labels, printer, version, log = console.log }) {
  const geo = labels.geometry;

  async function preview(req, res, url) {
    const { realistic = false, ...input } = await labelInput(req, url);
    const label = await labels.render(labels.parseLabel(input));
    if (!realistic) return send(res, 200, toPng(label.canvas), "image/png");
    const { canvas, warnings } = labels.simulate(label);
    return send(res, 200, toPng(canvas), "image/png", {
      "X-Label-Warnings": JSON.stringify(warnings),
      "Access-Control-Expose-Headers": "X-Label-Warnings",
    });
  }

  const routes = [
    {
      method: "GET",
      path: "/",
      summary: "web page: type a label, preview, print",
      handle: (req, res) => send(res, 200, PAGE, "text/html; charset=utf-8"),
    },
    { method: "GET", path: "/api", summary: "this description", handle: (req, res) => send(res, 200, describe()) },
    {
      method: "GET",
      path: "/health",
      summary: "server health, no printer contact",
      handle: (req, res) => send(res, 200, { ok: true, ...printer.state() }),
    },
    {
      method: "GET",
      path: "/status",
      summary: "battery, labels left and whether the printer is reachable (connects to it)",
      async handle(req, res) {
        try {
          send(res, 200, await printer.status());
        } catch (e) {
          send(res, e.status ?? 500, { online: false, printer: printer.name(), error: e.message });
        }
      },
    },
    {
      method: "GET",
      path: "/preview",
      summary:
        "PNG of the exact bitmap sent to the printer, from query parameters; add realistic=1 for a simulated sticker " +
        "with warnings in the X-Label-Warnings header (JSON array)",
      handle: preview,
    },
    { method: "POST", path: "/preview", summary: "same as GET /preview, with the label in the body like /print", handle: preview },
    {
      method: "POST",
      path: "/print",
      summary:
        "print a label: JSON with the fields below, or a text/plain, image/svg+xml or image/* body " +
        "(other fields then go in the query string)",
      async handle(req, res, url) {
        const { copies = 1, ...request } = labels.parsePrint(await labelInput(req, url));
        const label = await labels.render(request);
        send(res, 200, await printer.print(label, copies));
      },
    },
    {
      method: "POST",
      path: "/print/proof",
      summary: "print a calibration label showing the safe area and the profile's margins",
      handle: async (req, res) => send(res, 200, await printer.print(labels.proof())),
    },
    {
      method: "POST",
      path: "/mcp",
      summary: "MCP server (Streamable HTTP, stateless). Tools: preview, print, printer_status",
      async handle(req, res) {
        const body = parseJson(await readBody(req));
        await handleMcp(req, res, body, { labels, printer, version });
      },
    },
  ];

  function describe() {
    const fields = Object.fromEntries(Object.entries(printFields(labels.maxCopies)).map(([key, schema]) => [key, schema.description]));
    return {
      name: "niim-remote",
      version,
      label_size_mm: labels.profile.label_mm,
      printable_area_mm: geo.printableMm,
      routes: Object.fromEntries(routes.map((r) => [`${r.method} ${r.path}`, r.summary])),
      fields,
      svg:
        `drawn 1:1 on the ${geo.width}x${geo.height} dot grid (viewBox 0 0 ${geo.width} ${geo.height}); ` +
        `safe area x ${geo.safe.x0}-${geo.safe.x1}, y ${geo.safe.y0}-${geo.safe.y1}; fonts ${fontFamilies.join(", ")}; ` +
        '<icon name="carrot" x y size/> inserts a Lucide icon',
      examples: [
        'curl -d "Hello" http://HOST:PORT/print',
        "curl -d $'Line one\\nLine two' 'http://HOST:PORT/print?border=1'",
        "curl --data-binary @logo.png -H 'Content-Type: image/png' http://HOST:PORT/print",
        "curl 'http://HOST:PORT/preview?text=Hello&realistic=1' -o preview.png",
      ],
    };
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "*",
      });
      return res.end();
    }
    const matches = routes.filter((r) => r.path === path);
    const match = matches.find((r) => r.method === req.method);
    if (!match) {
      if (matches.length) throw new HttpError(405, `use ${matches.map((r) => r.method).join(" or ")} for ${path}`);
      throw new NotFound("not found; see GET /api");
    }
    await match.handle(req, res, url);
  }

  return http.createServer(async (req, res) => {
    const started = Date.now();
    try {
      await route(req, res);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (!res.headersSent) send(res, status, { error: status === 500 ? "internal error" : e.message });
      if (status === 500) console.error(e);
    } finally {
      log(`${req.socket.remoteAddress ?? "-"} ${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });
}
