import { createRequire } from "node:module";
import { Mutex } from "async-mutex";
import { PrinterError, PrinterUnavailable } from "./errors.js";

const { ImageEncoder, PageColorType, LabelType } = createRequire(import.meta.url)("@mmote/niimbluelib");

const CONNECT_TIMEOUT_MS = 30_000;
const CONNECT_ATTEMPTS = 2;
const HEARTBEAT_FAILURES_BEFORE_DISCONNECT = 5;
const STATUS_POLL_MS = 500;
const STATUS_TIMEOUT_MS = 8_000;

function labelsLeft(rfid) {
  const tag = rfid?.labelRfidInfo;
  if (!tag?.tagPresent) return { present: false };
  return {
    present: true,
    total: tag.allPaper,
    used: tag.usedPaper,
    remaining: tag.allPaper >= 0 && tag.usedPaper >= 0 ? tag.allPaper - tag.usedPaper : undefined,
    barcode: tag.barCode,
  };
}

export function createPrinter({
  client,
  profile,
  idleDisconnectMs,
  keepaliveMs = 0,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
  log = console.log,
}) {
  const jobs = new Mutex();
  let idleTimer;
  let keepaliveTimer;
  let lastError;

  client.on("disconnect", () => log("printer disconnected"));
  client.on("heartbeatfailed", (e) => {
    if (e.failedAttempts >= HEARTBEAT_FAILURES_BEFORE_DISCONNECT) client.disconnect();
  });

  function scheduleIdleDisconnect() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!jobs.isLocked() && client.isConnected()) {
        log("idle, disconnecting");
        client.disconnect();
      }
    }, idleDisconnectMs);
  }

  function scheduleKeepalive() {
    if (!(keepaliveMs > 0)) return;
    clearTimeout(keepaliveTimer);
    keepaliveTimer = setTimeout(() => {
      withPrinter(() => client.fetchHeartbeatData()).then(
        () => log("keep-alive ok"),
        (e) => log(`keep-alive failed: ${e.message}`),
      );
    }, keepaliveMs);
  }

  async function connect() {
    if (client.isConnected()) return;
    log(`connecting to ${client.address || "the first printer found"}`);
    const abort = new AbortController();
    const timer = setTimeout(
      () => abort.abort(new PrinterUnavailable(`connecting to the printer timed out after ${connectTimeoutMs / 1000}s`)),
      connectTimeoutMs,
    );
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          const info = await client.connect({ signal: abort.signal });
          log(`connected to ${info.deviceName}`);
          return;
        } catch (e) {
          if (e instanceof PrinterUnavailable || abort.signal.aborted || attempt >= CONNECT_ATTEMPTS) throw e;
          log(`connecting failed (${e.message}), trying again`);
        }
      }
    } catch (e) {
      throw e instanceof PrinterUnavailable ? e : new PrinterUnavailable(e.message);
    } finally {
      clearTimeout(timer);
    }
  }

  function withPrinter(job) {
    return jobs.runExclusive(async () => {
      clearTimeout(idleTimer);
      try {
        await connect();
        const result = await job();
        lastError = undefined;
        return result;
      } catch (e) {
        lastError = { message: e.message, at: new Date().toISOString() };
        await client.disconnect().catch(() => {});
        throw e instanceof PrinterUnavailable ? e : new PrinterError(e.message);
      } finally {
        scheduleIdleDisconnect();
        scheduleKeepalive();
      }
    });
  }

  async function print(label, copies = 1) {
    const encoded = ImageEncoder.encodeCanvas(label.canvas, PageColorType.SingleColor, profile.print_direction);
    return withPrinter(async () => {
      const task = client.protocol.newPrintTask(profile.print_task, {
        density: profile.density,
        labelType: LabelType.WithGaps,
        totalPages: copies,
        statusPollIntervalMs: STATUS_POLL_MS,
        statusTimeoutMs: STATUS_TIMEOUT_MS,
        pageColor: encoded.pageColor,
      });
      const started = Date.now();
      try {
        await task.printInit();
        await task.printPage(encoded, copies);
        await task.waitForPageFinished();
        await task.waitForFinished();
      } finally {
        await task.printEnd();
      }
      return { printed: copies, seconds: Math.round((Date.now() - started) / 100) / 10 };
    });
  }

  async function status() {
    return withPrinter(async () => {
      const info = client.getPrinterInfo();
      const heartbeat = await client.fetchHeartbeatData();
      const rfid = await client.fetchRfidInfo();
      return {
        online: true,
        printer: client.deviceName ?? client.address,
        model: client.getModelMetadata()?.model,
        battery_percent: heartbeat?.batteryPercents ?? info.batteryPercents,
        labels: labelsLeft(rfid),
        lid_closed: heartbeat?.lidClosed,
        paper_inserted: heartbeat?.paperInserted,
        firmware: info.softwareVersion,
      };
    });
  }

  return {
    print,
    status,
    state: () => ({ connected: client.isConnected(), busy: jobs.isLocked(), last_error: lastError }),
    name: () => client.address || "auto",
    start: scheduleKeepalive,
    async stop() {
      clearTimeout(idleTimer);
      clearTimeout(keepaliveTimer);
      await client.disconnect().catch(() => {});
    },
  };
}
