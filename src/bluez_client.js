import { createRequire } from "node:module";
import nodeBle from "node-ble";

const require = createRequire(import.meta.url);
const { NiimbotAbstractClient, ConnectResult, ConnectEvent, DisconnectEvent, RawPacketSentEvent, Utils } =
  require("@mmote/niimbluelib");
const { Message } = createRequire(require.resolve("node-ble"))("dbus-next");

const SERVICE = "e7810a71-73ae-499d-8c15-faa9aef0c3f2";
const CHARACTERISTIC = "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f";
const PRINTER_NAME = /^[A-Z]{1,2}\d{1,3}[A-Z]?[-_]/i;

let session;

function bluetooth() {
  if (!session) {
    const s = nodeBle.createBluetooth();
    s.devices = new Map();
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

async function knownDevices() {
  const reply = await bluetooth().dbus.call(
    new Message({ destination: "org.bluez", path: "/", interface: "org.freedesktop.DBus.ObjectManager", member: "GetManagedObjects" }),
  );
  const out = [];
  for (const ifaces of Object.values(reply.body[0])) {
    const d = ifaces["org.bluez.Device1"];
    if (d) out.push({ address: d.Address?.value, name: d.Name?.value });
  }
  return out;
}

async function deviceFor(adapter, address) {
  const cache = session.devices;
  if (!cache.has(address)) cache.set(address, await adapter.getDevice(address));
  return cache.get(address);
}

function releaseOthers(gatt, keep) {
  for (const svc of Object.values(gatt._services ?? {})) {
    for (const ch of Object.values(svc._characteristics ?? {})) if (ch !== keep) ch.helper?.removeListeners?.();
  }
}

async function releaseChannel(channel) {
  await channel.stopNotifications().catch(() => {});
  channel.removeAllListeners("valuechanged");
  channel.helper?.removeListeners?.();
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
    let startedDiscovery = false;
    try {
      while (Date.now() < deadline) {
        const want = this.address.toLowerCase();
        const matches = want
          ? (d) => d.address?.toLowerCase() === want || d.name?.toLowerCase() === want
          : (d) => PRINTER_NAME.test(d.name ?? "");
        const hit = (await knownDevices()).find(matches);
        if (hit) {
          this.deviceName = hit.name ?? hit.address;
          return deviceFor(adapter, hit.address);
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
      releaseOthers(gatt, channel);
      this.channel = channel;
      channel.on("valuechanged", (buf) => this.processRawPacket(new Uint8Array(buf)));
      await channel.startNotifications();
      dev.removeAllListeners("disconnect");
      dev.once("disconnect", () => this.onDisconnected());
      this.device = dev;
    } catch (e) {
      if (this.channel) await releaseChannel(this.channel);
      this.channel = undefined;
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
    if (this.channel) releaseChannel(this.channel);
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
    if (this.channel) await releaseChannel(this.channel);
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
