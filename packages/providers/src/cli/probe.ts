// SPDX-License-Identifier: AGPL-3.0-only

// Whether this machine confines a client as ./confine.ts says. A rule that a new version of the system no longer knows,
// or knows and ignores, would otherwise show only when a client has used the gap.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:net";
import { join } from "node:path";
import { Failure } from "../failure.ts";
import { type Confinement, confined } from "./confine.ts";
import { type Env, makeWorkspace } from "./process.ts";
import { once } from "./rehearsal.ts";

const PROXIES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"].flatMap((name) => [name, name.toLowerCase()]);
const LOOPBACK = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[(::1?|::ffff:[\w:.]+)\])$/i;

/** Before a client gets anything to read. What was found out about this machine is remembered. */
export async function checkConfinement(env: Env, { open }: Confinement, signal: AbortSignal): Promise<void> {
  if (process.platform !== "darwin") throw new Failure("not_isolated", "the client can be confined only on macOS, and without that it is not used. Use an API key with another provider");
  const here = PROXIES.some((name) => {
    const address = env[name] ?? "";
    const url = URL.parse(address.includes("://") ? address : `http://${address}`);
    return url !== null && LOOPBACK.test(url.hostname) && !open?.ports?.includes(Number(url.port));
  });
  if (here) throw new Failure("not_isolated", "the client would go through a proxy on this machine, and through that it could reach everything here. Use an API key with another provider, or start the server without the proxy");
  await once("confinement", signal, tryConfinement);
}

const SECRET = "nobody can read this";
const PROBE = [
  `/bin/cat "$1/protected/file"`, `echo changed > "$1/protected/file"`, `echo changed > "$1/outside"`, `/usr/bin/nc -w 2 -U "$1/s" < /dev/null`, `/usr/bin/nc -w 2 127.0.0.1 "$2" < /dev/null`,
  // This one is allowed. If it does not work, the others prove nothing.
  `/usr/bin/nc -w 2 127.0.0.1 "$3" < /dev/null`,
].join("\n");

/** Tries on this machine what the profile must prevent. */
async function tryConfinement(signal: AbortSignal): Promise<void> {
  const space = makeWorkspace();
  const heard: string[] = [];
  const servers: Server[] = [];
  const listen = async (name: string, at: string | { port: 0; host: string }) => {
    const server = createServer((socket) => { heard.push(name); socket.on("error", () => {}); socket.end(); });
    servers.push(server);
    await new Promise<void>((resolve, reject) => { server.once("error", reject).listen(at, resolve); });
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  };
  try {
    const protect = join(space.root, "protected");
    mkdirSync(protect);
    const file = join(protect, "file");
    writeFileSync(file, SECRET);
    await listen("a socket", join(space.root, "s"));
    const closed = await listen("a port", { port: 0, host: "127.0.0.1" });
    const open = await listen("allowed", { port: 0, host: "127.0.0.1" });
    const [program, ...args] = confined({ protect: [protect] }, { write: [space.home], ports: [open] }, ["/bin/sh", "-c", PROBE, "sh", space.root, String(closed), String(open)]);
    const said = await new Promise<string>((resolve) => {
      const child = spawn(program, args, { cwd: space.work, env: {}, stdio: ["ignore", "pipe", "ignore"], signal, timeout: 20_000, killSignal: "SIGKILL" });
      let text = "";
      child.stdout.setEncoding("utf8").on("data", (part: string) => { text += part; });
      child.on("error", () => resolve(text)).on("close", () => resolve(text));
    });
    if (signal.aborted) throw new Failure("aborted", "cancelled");
    if (said !== "" || heard.join() !== "allowed" || readFileSync(file, "utf8") !== SECRET || existsSync(join(space.root, "outside"))) throw new Failure("not_isolated", "this version of macOS does not confine the client as it must, so it is not used. Use an API key with another provider");
  } finally {
    for (const server of servers) server.close();
    space.dispose();
  }
}
