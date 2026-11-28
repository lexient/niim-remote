import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadProfile } from "./profile.js";

const DEFAULT_PROFILE = fileURLToPath(new URL("../profile.json", import.meta.url));
const unsetIfEmpty = (schema) => z.preprocess((v) => (v === "" ? undefined : v), schema);

const Env = z.object({
  PORT: unsetIfEmpty(z.coerce.number().int().min(0).max(65535).default(8740)),
  HOST: unsetIfEmpty(z.string().default("0.0.0.0")),
  PRINTER: unsetIfEmpty(z.string().default("")),
  PROFILE: unsetIfEmpty(z.string().default(DEFAULT_PROFILE)),
  IDLE_DISCONNECT_S: unsetIfEmpty(z.coerce.number().min(0).default(120)),
  KEEPALIVE_MIN: unsetIfEmpty(z.coerce.number().min(0).default(0)),
  MAX_COPIES: unsetIfEmpty(z.coerce.number().int().min(1).default(20)),
});

export function loadConfig(env = process.env) {
  const result = Env.safeParse(env);
  if (!result.success) throw new Error(`invalid environment:\n${z.prettifyError(result.error)}`);
  const e = result.data;
  return {
    port: e.PORT,
    host: e.HOST,
    printer: e.PRINTER,
    profile: loadProfile(e.PROFILE),
    idleDisconnectMs: e.IDLE_DISCONNECT_S * 1000,
    keepaliveMs: e.KEEPALIVE_MIN * 60_000,
    maxCopies: e.MAX_COPIES,
  };
}
