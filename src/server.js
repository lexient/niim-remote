import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { renderText, renderImage, renderSvg, renderProof, renderRealistic, toPng, profile, safeBox } from "./render.js";
import { fontFamilies } from "./svg.js";
import { printCanvas, status, connectionState, printableAreaMm, shutdown } from "./printer.js";

const PORT = Number(process.env.PORT ?? 8740);
const HOST = process.env.HOST ?? "0.0.0.0";
const MAX_BODY = 10 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "body too large (max 10 MB)"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res, status, body, type = "application/json", headers = {}) {
  const data = type === "application/json" ? JSON.stringify(body, null, 2) + "\n" : body;
  res.writeHead(status, { "Content-Type": type, "Access-Control-Allow-Origin": "*", ...headers });
  res.end(data);
}

const truthy = (v) => v === true || v === 1 || ["1", "true", "yes", "on"].includes(String(v).toLowerCase());

async function labelFromRequest(req, url) {
  const q = Object.fromEntries(url.searchParams);
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  let opts = { ...q };
  let image;
  let svg;
  if (req.method === "POST") {
    const body = await readBody(req);
    if (type === "application/json") {
      try {
        opts = { ...q, ...JSON.parse(body.toString("utf8") || "{}") };
      } catch {
        throw new HttpError(400, "invalid JSON");
      }
      if (opts.image) image = Buffer.from(String(opts.image).replace(/^data:[^,]*,/, ""), "base64");
      if (opts.svg) svg = String(opts.svg);
    } else if (type === "image/svg+xml") {
      svg = body.toString("utf8");
    } else if (type.startsWith("image/") || type === "application/octet-stream") {
      image = body;
    } else if (body.length) {
      opts.text = body.toString("utf8");
    }
  }
  const quantity = opts.quantity === undefined ? 1 : Number(opts.quantity);
  let canvas;
  if (svg) {
    canvas = await renderSvg(svg);
  } else if (image) {
    try {
      canvas = await renderImage(image);
    } catch (e) {
      throw new HttpError(400, `could not read image: ${e.message}`);
    }
  } else if (opts.text && String(opts.text).trim()) {
    canvas = renderText(String(opts.text), { border: truthy(opts.border), bold: truthy(opts.bold) });
  } else {
    throw new HttpError(400, 'send "text", "svg" or an image');
  }
  return { canvas, quantity, opts };
}

function buildMcpServer() {
  const [len, wid] = printableAreaMm();
  const b = safeBox();
  const [W, H] = profile.image_px;
  const server = new McpServer(
    { name: "niim-remote", version: "1.0.0" },
    {
      instructions:
        `Prints ${profile.label_mm[0]} x ${profile.label_mm[1]} mm stickers (printable area about ${len} x ${wid} mm) ` +
        "on a thermal label printer. Black only, no grey. " +
        "Every print uses a real label, so call preview first unless the request is clear. " +
        "Previews closely match real prints; fix anything listed under Warnings before printing.\n\n" +
        "Simple labels: send text. It is centred, wrapped and sized to fill the label; 1-3 words or 2 short lines print largest.\n\n" +
        "Layouts (icons, corners, several styles, tables, alignment): send svg. " +
        `Use viewBox="0 0 ${W} ${H}": one unit is one printer dot (0.125 mm), x runs along the label. ` +
        `Keep everything inside x ${b.x0}-${b.x1}, y ${b.y0}-${b.y1}. ` +
        `Fonts: font-family ${fontFamilies.join(", ")}, with font-weight="bold" and font-style="italic". ` +
        'Align with text-anchor="start|middle|end" (y is the baseline). SVG text does not wrap: break lines yourself. ' +
        'Icons: <icon name="carrot" x="24" y="4" size="32"/> places any Lucide icon (lucide.dev names); an unknown name returns suggestions. ' +
        "Use font-size 12 or more and lines at least 2 units thick; thin italic serif breaks up.",
    },
  );

  const label = {
    text: z.string().max(200).optional().describe('Label text; "\\n" for a new line. Long text wraps and shrinks to fit.'),
    svg: z.string().optional().describe("Instead of text: an SVG layout on the printer's dot grid (see instructions)"),
    image: z.string().optional().describe("Instead of text: a base64 PNG, JPEG, WebP or GIF, scaled to fit"),
    border: z.boolean().optional().describe("Box around the text"),
    bold: z.boolean().optional(),
  };

  async function render({ text, svg, image, border, bold }) {
    const given = [text?.trim() && "text", svg && "svg", image && "image"].filter(Boolean);
    if (given.length !== 1) throw new Error("send exactly one of text, svg or image");
    if (svg) return renderSvg(svg);
    if (image) return renderImage(Buffer.from(image.replace(/^data:[^,]*,/, ""), "base64"));
    return renderText(text, { border, bold });
  }

  function simulation(canvas) {
    const { canvas: sim, warnings } = renderRealistic(canvas);
    return [
      { type: "image", mimeType: "image/png", data: toPng(sim).toString("base64") },
      { type: "text", text: warnings.length ? `Warnings:\n- ${warnings.join("\n- ")}` : "No print problems spotted." },
    ];
  }

  server.registerTool(
    "preview",
    {
      description: "Show how a label will look when printed, without printing. Returns a picture of the sticker and any warnings.",
      inputSchema: label,
      annotations: { readOnlyHint: true },
    },
    async (args) => ({ content: simulation(await render(args)) }),
  );

  server.registerTool(
    "print",
    {
      description: "Print a label. Returns a picture of what was printed.",
      inputSchema: { ...label, copies: z.number().int().min(1).max(20).optional().describe("Default 1") },
      annotations: { destructiveHint: false },
    },
    async ({ copies, ...args }) => {
      const canvas = await render(args);
      const r = await printCanvas(canvas, { quantity: copies ?? 1 });
      return { content: [{ type: "text", text: `Printed ${r.printed} label(s) in ${r.seconds}s.` }, ...simulation(canvas)] };
    },
  );

  server.registerTool(
    "printer_status",
    {
      description: "Battery, labels left on the roll, and whether the printer is reachable.",
      annotations: { readOnlyHint: true },
    },
    async () => ({ content: [{ type: "text", text: JSON.stringify(await status(), null, 2) }] }),
  );

  return server;
}

async function handleMcp(req, res) {
  if (req.method !== "POST") {
    return send(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  }
  let body;
  try {
    body = JSON.parse((await readBody(req)).toString("utf8"));
  } catch {
    return send(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
  }
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

const INDEX_HTML = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Label printer</title>
<style>body{font:16px system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}textarea{width:100%;font:inherit}
img{width:100%;margin:1rem 0 .3rem}button{font:inherit;padding:.4rem 1rem}code{font-size:.85em}</style>
<h1>Label printer</h1>
<textarea id="t" rows="2" placeholder="Hello">Hello</textarea>
<label><input type="checkbox" id="b"> Border</label> <label><input type="checkbox" id="w"> Bold</label>
<label>Copies <input type="number" id="q" value="1" min="1" max="20" style="width:3rem"></label>
<img id="p" alt="preview"><div id="warn" style="color:#a40;font-size:.9em"></div>
<button id="go">Print</button> <span id="s"></span>
<p><code>curl -d "Hello" http://HOST/print</code> &middot; <a href="/status">status</a> &middot; <a href="/api">API</a> &middot; MCP at <code>/mcp</code></p>
<script>
const $=id=>document.getElementById(id);
const qs=()=>new URLSearchParams({text:$('t').value,border:$('b').checked,bold:$('w').checked});
let pv=0;
const upd=async()=>{ if(!$('t').value.trim()) return; const n=++pv;
  const r=await fetch('/preview?'+qs()+'&realistic=1'); if(n!==pv||!r.ok) return;
  const w=JSON.parse(r.headers.get('X-Label-Warnings')||'[]'); $('warn').textContent=w.join(' ');
  const old=$('p').src; $('p').src=URL.createObjectURL(await r.blob()); if(old.startsWith('blob:')) URL.revokeObjectURL(old); };
for(const id of ['t','b','w']) $(id).addEventListener('input',upd); upd();
document.querySelector('code').textContent=document.querySelector('code').textContent.replace('HOST',location.host);
$('go').onclick=async()=>{ $('s').textContent='Printing...'; $('go').disabled=true;
  const r=await fetch('/print?'+qs()+'&quantity='+$('q').value,{method:'POST'}); const j=await r.json();
  $('s').textContent=r.ok?'Printed '+j.printed+' in '+j.seconds+'s':'Error: '+j.error; $('go').disabled=false; };
</script>`;

const API_DOC = {
  name: "niim-remote",
  label_size_mm: profile.label_mm,
  printable_area_mm: printableAreaMm(),
  endpoints: {
    "GET /": "web page: type a label, preview, print",
    "GET /status": "battery, labels left, reachability (connects to the printer)",
    "GET /health": "server health, no printer contact",
    "GET /preview?text=...&border=1&bold=1": "PNG of the exact bitmap sent to the printer",
    "GET /preview?text=...&realistic=1": "PNG simulating the printed sticker on its backing; warnings in the X-Label-Warnings header (JSON array)",
    "POST /preview": "same body as /print, returns PNG (add ?realistic=1 for the simulation)",
    "POST /print": 'JSON {"text": "...", "border": true, "bold": false, "quantity": 1}, {"svg": "<svg ...>"} or {"image": "<base64>"}; or a text/plain, image/svg+xml or image/* body. Options can also go in the query string.',
    "POST /print/proof": "print the calibration proof label",
    svg: `SVG is drawn 1:1 on the ${profile.image_px[0]}x${profile.image_px[1]} dot grid (viewBox 0 0 ${profile.image_px[0]} ${profile.image_px[1]}). Safe area x ${safeBox().x0}-${safeBox().x1}, y ${safeBox().y0}-${safeBox().y1}. Fonts: ${fontFamilies.join(", ")}. <icon name="carrot" x y size/> inserts a Lucide icon.`,
    "POST /mcp": "MCP (Streamable HTTP, stateless). Tools: preview, print, printer_status",
  },
  examples: [
    'curl -d "Hello" http://HOST:PORT/print',
    "curl -d 'Line one\\nLine two' 'http://HOST:PORT/print?border=1'",
    "curl --data-binary @logo.png -H 'Content-Type: image/png' http://HOST:PORT/print",
  ],
};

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
  if (path === "/mcp") return handleMcp(req, res);

  if (req.method === "GET" && path === "/") {
    return (req.headers.accept ?? "").includes("text/html")
      ? send(res, 200, INDEX_HTML, "text/html; charset=utf-8")
      : send(res, 200, API_DOC);
  }
  if (req.method === "GET" && path === "/api") return send(res, 200, API_DOC);
  if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true, ...connectionState() });
  if (req.method === "GET" && path === "/status") {
    const s = await status();
    return send(res, s.online ? 200 : 503, s);
  }
  if (path === "/preview" && (req.method === "GET" || req.method === "POST")) {
    const { canvas, opts } = await labelFromRequest(req, url);
    if (!truthy(opts.realistic)) return send(res, 200, toPng(canvas), "image/png");
    const { canvas: sim, warnings } = renderRealistic(canvas);
    return send(res, 200, toPng(sim), "image/png", {
      "X-Label-Warnings": JSON.stringify(warnings),
      "Access-Control-Expose-Headers": "X-Label-Warnings",
    });
  }
  if (req.method === "POST" && path === "/print") {
    const { canvas, quantity } = await labelFromRequest(req, url);
    return send(res, 200, await printCanvas(canvas, { quantity }));
  }
  if (req.method === "POST" && path === "/print/proof") {
    return send(res, 200, await printCanvas(renderProof()));
  }
  throw new HttpError(404, "not found; see GET /api");
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  try {
    await route(req, res);
  } catch (e) {
    const status = e.status ?? 500;
    if (!res.headersSent) send(res, status, { error: e.message });
    if (status >= 500) console.error(e);
  } finally {
    console.log(`${req.socket.remoteAddress} ${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
  }
});

server.listen(PORT, HOST, () => console.log(`listening on ${HOST}:${PORT}, printer ${process.env.PRINTER || "auto"}`));

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    console.log(`${sig}, shutting down`);
    server.close();
    await shutdown();
    process.exit(0);
  });
}
