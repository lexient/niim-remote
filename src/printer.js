import { createRequire } from "node:module";
import { Mutex } from "async-mutex";
import { NiimbotBluezClient } from "./bluez_client.js";
import { profile } from "./render.js";

const require = createRequire(import.meta.url);
const { ImageEncoder, PageColorType, LabelType } = require("@mmote/niimbluelib");

const IDLE_DISCONNECT_MS = Number(process.env.IDLE_DISCONNECT_S ?? 120) * 1000;
const MAX_QUANTITY = Number(process.env.MAX_QUANTITY ?? 20);
const KEEPALIVE_MS = Number(process.env.KEEPALIVE_MIN ?? 0) * 60_000;

const client = new NiimbotBluezClient(process.env.PRINTER || "");
const jobs = new Mutex();
let idleTimer;
let keepaliveTimer;
let lastError;

client.on("disconnect", () => console.log("printer disconnected"));
client.on("heartbeatfailed", (e) => {
  if (e.failedAttempts >= 5) client.disconnect();
});

function scheduleIdleDisconnect() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!jobs.isLocked() && client.isConnected()) {
      console.log("idle, disconnecting");
      client.disconnect();
    }
  }, IDLE_DISCONNECT_MS);
}

function scheduleKeepalive() {
  if (!(KEEPALIVE_MS > 0)) return;
  clearTimeout(keepaliveTimer);
  keepaliveTimer = setTimeout(async () => {
    try {
      await withPrinter(() => client.fetchHeartbeatData());
      console.log("keep-alive ok");
    } catch (e) {
      console.log(`keep-alive failed: ${e.message}`);
    }
  }, KEEPALIVE_MS);
}

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function ensureConnected() {
  clearTimeout(idleTimer);
  if (client.isConnected()) return;
  console.log(`connecting to ${client.address || "the first printer found"}`);
  const info = await withTimeout(client.connect(), 30_000, "connecting to the printer");
  console.log(`connected to ${info.deviceName}`);
}

async function withPrinter(fn) {
  return jobs.runExclusive(async () => {
    try {
      await ensureConnected();
      const out = await fn();
      lastError = undefined;
      return out;
    } catch (e) {
      lastError = { message: e.message, at: new Date().toISOString() };
      await client.disconnect().catch(() => {});
      throw e;
    } finally {
      scheduleIdleDisconnect();
      scheduleKeepalive();
    }
  });
}

export async function printCanvas(canvas, { quantity = 1 } = {}) {
  quantity = Math.trunc(quantity);
  if (!(quantity >= 1 && quantity <= MAX_QUANTITY)) {
    throw Object.assign(new Error(`quantity must be 1-${MAX_QUANTITY}`), { status: 400 });
  }
  const encoded = ImageEncoder.encodeCanvas(canvas, PageColorType.SingleColor, profile.print_direction ?? "left");
  return withPrinter(async () => {
    const task = client.protocol.newPrintTask(profile.print_task ?? "D110", {
      density: profile.density,
      labelType: LabelType.WithGaps,
      totalPages: quantity,
      statusPollIntervalMs: 500,
      statusTimeoutMs: 8_000,
      pageColor: encoded.pageColor,
    });
    const started = Date.now();
    try {
      await task.printInit();
      await task.printPage(encoded, quantity);
      await task.waitForPageFinished();
      await task.waitForFinished();
    } finally {
      await task.printEnd();
    }
    return { printed: quantity, seconds: Math.round((Date.now() - started) / 100) / 10 };
  });
}

function labelInfo(rfid) {
  const l = rfid?.labelRfidInfo;
  if (!l?.tagPresent) return { present: false };
  return {
    present: true,
    total: l.allPaper,
    used: l.usedPaper,
    remaining: l.allPaper >= 0 && l.usedPaper >= 0 ? l.allPaper - l.usedPaper : undefined,
    barcode: l.barCode,
  };
}

export async function status() {
  try {
    return await withPrinter(async () => {
      const info = client.getPrinterInfo();
      const hb = await client.fetchHeartbeatData();
      const rfid = await client.fetchRfidInfo();
      const meta = client.getModelMetadata();
      return {
        online: true,
        printer: client.deviceName ?? client.address,
        model: meta?.model,
        battery_percent: hb?.batteryPercents ?? info.batteryPercents,
        labels: labelInfo(rfid),
        lid_closed: hb?.lidClosed,
        paper_inserted: hb?.paperInserted,
        firmware: info.softwareVersion,
        label_size_mm: profile.label_mm,
        printable_area_mm: printableAreaMm(),
      };
    });
  } catch (e) {
    return { online: false, printer: client.address || "auto", error: e.message };
  }
}

export function printableAreaMm() {
  const [w, h] = profile.image_px;
  const len = (w - 2 * profile.end_margin_px) / 8;
  const wid = (h - profile.top_margin_px - profile.bottom_margin_px) / 8;
  return [Math.round(len * 10) / 10, Math.round(wid * 10) / 10];
}

export function connectionState() {
  return { connected: client.isConnected(), busy: jobs.isLocked(), last_error: lastError };
}

scheduleKeepalive();

export async function shutdown() {
  clearTimeout(idleTimer);
  clearTimeout(keepaliveTimer);
  await client.disconnect().catch(() => {});
}
