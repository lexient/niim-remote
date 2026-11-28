import { createRequire } from "node:module";
import dbus from "dbus-next";
import { PrinterUnavailable } from "./errors.js";

const require = createRequire(import.meta.url);
const { NiimbotAbstractClient, ConnectResult, ConnectEvent, DisconnectEvent, RawPacketSentEvent, Utils } =
  require("@mmote/niimbluelib");

const BLUEZ = "org.bluez";
const ADAPTER = "org.bluez.Adapter1";
const DEVICE = "org.bluez.Device1";
const CHARACTERISTIC = "org.bluez.GattCharacteristic1";
const PROPERTIES = "org.freedesktop.DBus.Properties";
const OBJECT_MANAGER = "org.freedesktop.DBus.ObjectManager";
const PRINTER_CHARACTERISTIC_UUID = "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f";
const PRINTER_NAME = /^[A-Z]{1,2}\d{1,3}[A-Z]?[-_]/i;
const FIND_TIMEOUT_MS = 15_000;
const SERVICES_TIMEOUT_MS = 10_000;
const POLL_MS = 500;

function unwrap(interfaces) {
  const out = {};
  for (const [name, props] of Object.entries(interfaces)) {
    out[name] = Object.fromEntries(Object.entries(props).map(([key, variant]) => [key, variant.value]));
  }
  return out;
}

function abortion(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

export class BluezClient extends NiimbotAbstractClient {
  constructor(address = "", { openBus = () => dbus.systemBus(), findTimeoutMs = FIND_TIMEOUT_MS } = {}) {
    super();
    this.setHeartbeatAutoStart(false);
    this.address = address;
    this.openBus = openBus;
    this.findTimeoutMs = findTimeoutMs;
    this.deviceName = undefined;
    this.link = undefined;
    this.session = undefined;
  }

  getType() {
    return "bluetooth";
  }

  bus() {
    if (!this.session) {
      const bus = this.openBus();
      const session = { bus, objectManager: undefined, failed: undefined };
      session.failed = new Promise((_, reject) => {
        bus.on("error", (e) => {
          if (this.session === session) this.close();
          reject(new Error(`D-Bus: ${e.message}`));
        });
      });
      session.failed.catch(() => {});
      this.session = session;
    }
    return this.session;
  }

  close() {
    this.session?.bus.disconnect();
    this.session = undefined;
  }

  stepper(signal) {
    const stops = [this.bus().failed];
    if (signal) {
      const aborted = abortion(signal);
      aborted.catch(() => {});
      stops.push(aborted);
    }
    return (promise) => Promise.race([promise, ...stops]);
  }

  async managedObjects() {
    const session = this.bus();
    session.objectManager ??= session.bus
      .getProxyObject(BLUEZ, "/")
      .then((root) => root.getInterface(OBJECT_MANAGER))
      .catch((e) => {
        session.objectManager = undefined;
        throw e;
      });
    const objects = await (await session.objectManager).GetManagedObjects();
    return Object.entries(objects).map(([path, interfaces]) => ({ path, interfaces: unwrap(interfaces) }));
  }

  async proxy(path) {
    return this.bus().bus.getProxyObject(BLUEZ, path);
  }

  matches(device) {
    if ("Class" in device) return false;
    const wanted = this.address.toLowerCase();
    if (!wanted) return PRINTER_NAME.test(device.Name ?? "");
    return device.Address?.toLowerCase() === wanted || device.Name?.toLowerCase() === wanted;
  }

  async findDevice(step) {
    const adapterPath = (await step(this.managedObjects())).find((o) => o.interfaces[ADAPTER])?.path;
    if (!adapterPath) throw new PrinterUnavailable("No Bluetooth adapter found");
    const adapterObject = await step(this.proxy(adapterPath));
    const adapter = adapterObject.getInterface(ADAPTER);
    const adapterProps = adapterObject.getInterface(PROPERTIES);
    if (!(await step(adapterProps.Get(ADAPTER, "Powered"))).value) throw new PrinterUnavailable("Bluetooth adapter is powered off");

    const deadline = Date.now() + this.findTimeoutMs;
    let scanning = false;
    try {
      while (Date.now() < deadline) {
        const hit = (await step(this.managedObjects())).find((o) => o.interfaces[DEVICE] && this.matches(o.interfaces[DEVICE]));
        if (hit) {
          const device = hit.interfaces[DEVICE];
          this.deviceName = device.Name ?? device.Address;
          return hit.path;
        }
        if (!scanning && !(await step(adapterProps.Get(ADAPTER, "Discovering"))).value) {
          await step(adapter.SetDiscoveryFilter({ Transport: new dbus.Variant("s", "le") }));
          await step(adapter.StartDiscovery());
          scanning = true;
        }
        await step(Utils.sleep(POLL_MS));
      }
    } finally {
      if (scanning) await adapter.StopDiscovery().catch(() => {});
    }
    const who = this.address ? `Printer ${this.address} not found` : "No printer found";
    throw new PrinterUnavailable(`${who}. Is it switched on and in range?`);
  }

  async waitForServices(step, deviceProps) {
    const deadline = Date.now() + SERVICES_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if ((await step(deviceProps.Get(DEVICE, "ServicesResolved"))).value) return;
      await step(Utils.sleep(POLL_MS / 5));
    }
    throw new Error("The printer connected but its Bluetooth services did not appear");
  }

  async connect({ signal } = {}) {
    await this.disconnect();
    const step = this.stepper(signal);
    const devicePath = await this.findDevice(step);
    const deviceObject = await step(this.proxy(devicePath));
    const link = {
      device: deviceObject.getInterface(DEVICE),
      deviceProps: deviceObject.getInterface(PROPERTIES),
      characteristic: undefined,
      characteristicProps: undefined,
      onValue: (iface, changed) => {
        if (iface === CHARACTERISTIC && changed.Value) this.processRawPacket(new Uint8Array(changed.Value.value));
      },
      onDevice: (iface, changed) => {
        if (iface === DEVICE && changed.Connected?.value === false) this.onDisconnected();
      },
    };
    try {
      await step(link.device.Connect());
      await this.waitForServices(step, link.deviceProps);
      const found = (await step(this.managedObjects())).find(
        (o) => o.path.startsWith(`${devicePath}/`) && o.interfaces[CHARACTERISTIC]?.UUID?.toLowerCase() === PRINTER_CHARACTERISTIC_UUID,
      );
      if (!found) throw new Error("This device does not look like a Niimbot printer");
      const characteristicObject = await step(this.proxy(found.path));
      link.characteristic = characteristicObject.getInterface(CHARACTERISTIC);
      link.characteristicProps = characteristicObject.getInterface(PROPERTIES);
      link.characteristicProps.on("PropertiesChanged", link.onValue);
      await step(link.characteristic.StartNotify());
      link.deviceProps.on("PropertiesChanged", link.onDevice);
      this.link = link;
      await step(this.negotiateAndGetPrinterInfo(() => this.disconnect()));
    } catch (e) {
      this.link = link;
      await this.disconnect();
      throw e;
    }
    const result = { deviceName: this.deviceName, result: this.printerInfo.connectResult ?? ConnectResult.FirmwareErrors };
    this.emit("connect", new ConnectEvent(result));
    return result;
  }

  release() {
    const link = this.link;
    this.link = undefined;
    if (!link) return undefined;
    link.characteristicProps?.removeListener("PropertiesChanged", link.onValue);
    link.deviceProps.removeListener("PropertiesChanged", link.onDevice);
    return link;
  }

  onDisconnected() {
    if (this.release()) this.emit("disconnect", new DisconnectEvent());
  }

  isConnected() {
    return this.link?.characteristic !== undefined;
  }

  async disconnect() {
    const link = this.release();
    if (!link) return;
    await link.characteristic?.StopNotify().catch(() => {});
    await link.device.Disconnect().catch(() => {});
    this.emit("disconnect", new DisconnectEvent());
  }

  async sendRaw(data, force) {
    const send = async () => {
      if (!this.isConnected()) throw new Error("Not connected");
      await Utils.sleep(this.packetIntervalMs);
      await this.link.characteristic.WriteValue(Buffer.from(data), { type: new dbus.Variant("s", "command") });
      this.emit("rawpacketsent", new RawPacketSentEvent(data));
    };
    if (force) await send();
    else await this.mutex.runExclusive(send);
  }
}
