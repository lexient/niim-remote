import { createRequire } from "node:module";
import nodeBle from "node-ble";

const require = createRequire(import.meta.url);
const { NiimbotAbstractClient, ConnectResult, ConnectEvent, DisconnectEvent, RawPacketSentEvent, Utils } =
  require("@mmote/niimbluelib");

const SERVICE = "e7810a71-73ae-499d-8c15-faa9aef0c3f2";
const CHARACTERISTIC = "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f";
const PRINTER_NAME = /^[A-Z]{1,2}\d{1,3}[A-Z]?[-_]/i;

let session;

function bluetooth() {
  if (!session) {
    const s = nodeBle.createBluetooth();
    s.bluetooth.dbus.on("error", (err) => {
      console.error(`D-Bus error: ${err.message}`);
      if (session === s) session = undefined;
      try {
        s.destroy();
      } catch {}
    });
    session = s;
  }
  return session.bluetooth;
}

export class NiimbotBluezClient extends NiimbotAbstractClient {
  constructor(address) {
    super();
    this.address = address;
    this.device = undefined;
    this.channel = undefined;
    this.deviceName = undefined;
  }

  async findDevice(timeoutMs) {
    const adapter = await bluetooth().defaultAdapter();
    if (!(await adapter.isPowered())) throw new Error("Bluetooth adapter is powered off");
    const deadline = Date.now() + timeoutMs;
    const want = this.address.toLowerCase();
    let startedDiscovery = false;
    try {
      while (Date.now() < deadline) {
        for (const addr of await adapter.devices()) {
          const dev = await adapter.getDevice(addr);
          const name = await dev.getName().catch(() => undefined);
          const hit = want ? addr.toLowerCase() === want || name?.toLowerCase() === want : PRINTER_NAME.test(name ?? "");
          if (hit) {
            this.deviceName = name ?? addr;
            return dev;
          }
        }
        if (!startedDiscovery && !(await adapter.isDiscovering())) {
          await adapter.startDiscovery();
          startedDiscovery = true;
        }
        await Utils.sleep(500);
      }
    } finally {
      if (startedDiscovery) await adapter.stopDiscovery().catch(() => {});
    }
    const who = this.address ? `Printer ${this.address} not found` : "No printer found";
    throw new Error(`${who}. Is it switched on and in range?`);
  }

  async connect() {
    await this.disconnect();
    const dev = await this.findDevice(15_000);
    await dev.connect();
    try {
      const gatt = await dev.gatt();
      const service = await gatt.getPrimaryService(SERVICE);
      const channel = await service.getCharacteristic(CHARACTERISTIC);
      channel.on("valuechanged", (buf) => this.processRawPacket(new Uint8Array(buf)));
      await channel.startNotifications();
      dev.once("disconnect", () => this.onDisconnected());
      this.device = dev;
      this.channel = channel;
    } catch (e) {
      await dev.disconnect().catch(() => {});
      throw e;
    }
    await this.negotiateAndGetPrinterInfo(() => this.disconnect());
    const result = { deviceName: this.deviceName, result: this.printerInfo.connectResult ?? ConnectResult.FirmwareErrors };
    this.emit("connect", new ConnectEvent(result));
    return result;
  }

  onDisconnected() {
    if (!this.device) return;
    this.stopHeartbeat();
    this.channel?.removeAllListeners("valuechanged");
    this.device = undefined;
    this.channel = undefined;
    this.emit("disconnect", new DisconnectEvent());
  }

  isConnected() {
    return this.device !== undefined && this.channel !== undefined;
  }

  async disconnect() {
    this.stopHeartbeat();
    const dev = this.device;
    if (this.channel) {
      await this.channel.stopNotifications().catch(() => {});
      this.channel.removeAllListeners("valuechanged");
    }
    this.device = undefined;
    this.channel = undefined;
    if (dev) {
      await dev.disconnect().catch(() => {});
      this.emit("disconnect", new DisconnectEvent());
    }
  }

  async sendRaw(data, force) {
    const send = async () => {
      if (!this.isConnected()) throw new Error("Not connected");
      await Utils.sleep(this.packetIntervalMs);
      await this.channel.writeValueWithoutResponse(Buffer.from(data));
      this.emit("rawpacketsent", new RawPacketSentEvent(data));
    };
    if (force) await send();
    else await this.mutex.runExclusive(send);
  }
}
