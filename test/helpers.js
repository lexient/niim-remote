import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { createLabels } from "../src/labels.js";
import { loadProfile } from "../src/profile.js";
import { PrinterUnavailable } from "../src/errors.js";

export const profile = loadProfile(fileURLToPath(new URL("../profile.json", import.meta.url)));

export function labels(maxCopies = 20) {
  return createLabels(profile, { maxCopies });
}

export async function waitFor(condition, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return true;
}

export function inkOutside(label, box) {
  const { width, height } = label.canvas;
  const d = label.canvas.getContext("2d").getImageData(0, 0, width, height).data;
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
      if (!inside && d[(y * width + x) * 4] < 128) count++;
    }
  }
  return count;
}

export function inkCount(label) {
  return inkOutside(label, { x0: 1, x1: 0, y0: 1, y1: 0 });
}

export class FakeClient extends EventEmitter {
  constructor({ connectMs = 0, failConnect, failFirstConnect, failPrint } = {}) {
    super();
    this.address = "";
    this.deviceName = "D110-TEST";
    this.connected = false;
    this.connects = 0;
    this.disconnects = 0;
    this.heartbeats = 0;
    this.pages = [];
    this.active = 0;
    this.maxActive = 0;
    this.aborted = false;
    this.connectMs = connectMs;
    this.failConnect = failConnect;
    this.failFirstConnect = failFirstConnect;
    this.failPrint = failPrint;
    this.protocol = { newPrintTask: (name, options) => this.task(name, options) };
  }

  async connect({ signal } = {}) {
    this.connects++;
    await new Promise((resolve, reject) => {
      if (this.connectMs === Infinity) {
        signal?.addEventListener("abort", () => {
          this.aborted = true;
          reject(signal.reason);
        });
        return;
      }
      setTimeout(resolve, this.connectMs);
    });
    if (this.failConnect) throw this.failConnect instanceof Error ? this.failConnect : new Error(this.failConnect);
    if (this.failFirstConnect && this.connects === 1) throw new Error(this.failFirstConnect);
    this.connected = true;
    return { deviceName: this.deviceName };
  }

  isConnected() {
    return this.connected;
  }

  async disconnect() {
    if (this.connected) this.disconnects++;
    this.connected = false;
  }

  async fetchHeartbeatData() {
    this.heartbeats++;
    return { batteryPercents: 80, lidClosed: true, paperInserted: true };
  }

  async fetchRfidInfo() {
    return { labelRfidInfo: { tagPresent: true, allPaper: 210, usedPaper: 10, barCode: "123" } };
  }

  getPrinterInfo() {
    return { softwareVersion: "5.0" };
  }

  getModelMetadata() {
    return { model: "D110" };
  }

  task(name, options) {
    const client = this;
    return {
      async printInit() {
        client.active++;
        client.maxActive = Math.max(client.maxActive, client.active);
      },
      async printPage(encoded, copies) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (client.failPrint) throw new Error(client.failPrint);
        client.pages.push({ name, options, encoded, copies });
      },
      async waitForPageFinished() {},
      async waitForFinished() {},
      async printEnd() {
        client.active--;
      },
    };
  }
}

export class FakePrinter {
  constructor({ unavailable = false } = {}) {
    this.unavailable = unavailable;
    this.printed = [];
  }

  async print(label, copies = 1) {
    if (this.unavailable) throw new PrinterUnavailable("No printer found. Is it switched on and in range?");
    this.printed.push({ label, copies });
    return { printed: copies, seconds: 1 };
  }

  async status() {
    if (this.unavailable) throw new PrinterUnavailable("No printer found. Is it switched on and in range?");
    return { online: true, printer: "D110-TEST" };
  }

  state() {
    return { connected: false, busy: false };
  }

  name() {
    return "auto";
  }
}
