import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

const ADAPTER_PATH = "/org/bluez/hci0";
const NOT_SUPPORTED = Buffer.from("555500010100aaaa", "hex");
const CHARACTERISTIC_UUID = "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f";
const variant = (value) => ({ value });

export function loadDump(name) {
  const exchanges = [];
  let request;
  for (const line of readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8").split("\n")) {
    const m = /^(>>|<<) (.+)$/.exec(line.trim());
    if (!m) continue;
    const bytes = m[2] === "NA" ? undefined : Buffer.from(m[2].replace(/ /g, ""), "hex");
    if (m[1] === ">>") request = bytes;
    else exchanges.push({ request, response: bytes });
  }
  return exchanges;
}

export class FakeBluez extends EventEmitter {
  constructor({ dump = loadDump("d110.dump"), name = "D110-TEST000001", address = "00:11:22:33:44:55", powered = true, visible = true, classicTwin = false, hangOnConnect = false } = {}) {
    super();
    this.dump = dump;
    this.devicePath = `${ADAPTER_PATH}/dev_${address.replaceAll(":", "_")}`;
    this.characteristicPath = `${this.devicePath}/service000c/char000d`;
    this.device = { Name: name, Address: address };
    this.powered = powered;
    this.visible = visible;
    this.classicTwin = classicTwin;
    this.hangOnConnect = hangOnConnect;
    this.connected = false;
    this.calls = [];
    this.written = [];
    this.emitters = [];
  }

  call(name) {
    this.calls.push(name);
  }

  propertiesInterface(get) {
    const props = new EventEmitter();
    props.Get = async (iface, name) => variant(get(iface, name));
    this.emitters.push(props);
    return props;
  }

  listeners() {
    return this.emitters.reduce((sum, e) => sum + e.listenerCount("PropertiesChanged"), 0);
  }

  objects() {
    const objects = { [ADAPTER_PATH]: { "org.bluez.Adapter1": { Powered: variant(this.powered) } } };
    if (this.classicTwin) {
      objects[`${ADAPTER_PATH}/dev_99_88_77_66_55_44`] = {
        "org.bluez.Device1": { Name: variant(this.device.Name), Address: variant("99:88:77:66:55:44"), Class: variant(263808) },
      };
    }
    if (this.visible) {
      objects[this.devicePath] = { "org.bluez.Device1": { Name: variant(this.device.Name), Address: variant(this.device.Address) } };
    }
    if (this.connected) {
      objects[this.characteristicPath] = { "org.bluez.GattCharacteristic1": { UUID: variant(CHARACTERISTIC_UUID) } };
    }
    return objects;
  }

  respond(data) {
    const entry = this.dump.find((e) => e.request?.equals(data));
    const response = entry ? entry.response : NOT_SUPPORTED;
    if (response) setImmediate(() => this.characteristicProps?.emit("PropertiesChanged", "org.bluez.GattCharacteristic1", { Value: variant(response) }, []));
  }

  dropConnection() {
    this.connected = false;
    this.deviceProps?.emit("PropertiesChanged", "org.bluez.Device1", { Connected: variant(false) }, []);
  }

  async getProxyObject(service, path) {
    const interfaces = {};
    if (path === "/") {
      interfaces["org.freedesktop.DBus.ObjectManager"] = { GetManagedObjects: async () => this.objects() };
    } else if (path === ADAPTER_PATH) {
      interfaces["org.bluez.Adapter1"] = {
        SetDiscoveryFilter: async (filter) => this.call(`SetDiscoveryFilter ${filter.Transport.value}`),
        StartDiscovery: async () => {
          this.call("StartDiscovery");
          this.visible = true;
        },
        StopDiscovery: async () => this.call("StopDiscovery"),
      };
      interfaces["org.freedesktop.DBus.Properties"] = this.propertiesInterface((iface, name) => (name === "Powered" ? this.powered : false));
    } else if (path === this.devicePath) {
      interfaces["org.bluez.Device1"] = {
        Connect: async () => {
          this.call("Connect");
          if (this.hangOnConnect) return new Promise(() => {});
          this.connected = true;
        },
        Disconnect: async () => {
          this.call("Disconnect");
          this.connected = false;
        },
      };
      this.deviceProps = this.propertiesInterface((iface, name) => (name === "ServicesResolved" ? this.connected : undefined));
      interfaces["org.freedesktop.DBus.Properties"] = this.deviceProps;
    } else if (path === this.characteristicPath) {
      interfaces["org.bluez.GattCharacteristic1"] = {
        StartNotify: async () => this.call("StartNotify"),
        StopNotify: async () => this.call("StopNotify"),
        WriteValue: async (data, options) => {
          this.written.push({ data: Buffer.from(data), type: options.type.value });
          this.respond(Buffer.from(data));
        },
      };
      this.characteristicProps = this.propertiesInterface(() => undefined);
      interfaces["org.freedesktop.DBus.Properties"] = this.characteristicProps;
    } else {
      throw new Error(`no object at ${path}`);
    }
    return { getInterface: (name) => interfaces[name] };
  }

  disconnect() {
    this.call("bus.disconnect");
  }
}
