import { readFileSync } from "node:fs";
import { BluezClient, closeBus } from "./bluez.js";
import { loadConfig } from "./config.js";
import { createHttpServer } from "./http.js";
import { createLabels } from "./labels.js";
import { createPrinter } from "./printer.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const config = loadConfig();
const labels = createLabels(config.profile, { maxCopies: config.maxCopies });
const printer = createPrinter({
  client: new BluezClient(config.printer),
  profile: config.profile,
  idleDisconnectMs: config.idleDisconnectMs,
  keepaliveMs: config.keepaliveMs,
});
const server = createHttpServer({ labels, printer, version });

server.listen(config.port, config.host, () => {
  console.log(`niim-remote ${version} listening on ${config.host}:${config.port}, printer ${printer.name()}`);
  printer.start();
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    console.log(`${signal}, shutting down`);
    server.close();
    await printer.stop();
    closeBus();
    process.exit(0);
  });
}
