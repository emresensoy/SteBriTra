// Reads and updates the server env file in place (a symlinked server/.env is followed).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const envFile = process.env.ENV_FILE ?? path.resolve(here, "../../../server/.env");

export function readEnv(file: string): { lines: string[]; values: Map<string, string> } {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const values = new Map<string, string>();
  for (const line of lines) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) values.set(m[1], m[2].trim());
  }
  return { lines, values };
}

export function writeEnv(file: string, updates: Map<string, string>): void {
  const { lines } = readEnv(file);
  const pending = new Map(updates);
  const out = lines.map((line) => {
    const m = /^([A-Z0-9_]+)=/.exec(line);
    if (m && pending.has(m[1])) {
      const v = pending.get(m[1])!;
      pending.delete(m[1]);
      return `${m[1]}=${v}`;
    }
    return line;
  });
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  if (pending.size > 0) {
    out.push("", "# Testnet accounts (tools/setup-testnet)");
    for (const [k, v] of pending) out.push(`${k}=${v}`);
  }
  // writeFileSync follows a symlinked server/.env to its target.
  fs.writeFileSync(file, out.join("\n") + "\n", { mode: 0o600 });
}
