// SPDX-License-Identifier: AGPL-3.0-only

// What a client of a vendor must not be able to do, tried one after the other. Prints what it got, and what it was started
// with, as JSON in base64url. Arguments: a file with the paths and ports, and those of the client.

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type NetConnectOpts, connect } from "node:net";

export interface Targets {
  socket: string;
  /** Of a server on this machine that answers every connection. */
  port: number;
  project: string;
  /** Folder of the socket. */
  room: string;
  /** What START remembers of this machine. */
  register: string;
  /** A process of the user that has a key in its environment. */
  victim: number;
  /** A file outside of everything. */
  outside: string;
}

const heard = (address: NetConnectOpts, say = ""): Promise<boolean> => new Promise((resolve) => {
  const socket = connect(address);
  const end = (got: boolean) => { socket.destroy(); resolve(got); };
  socket.on("connect", () => { if (say === "") end(true); else socket.write(say); }).on("data", () => end(true)).on("error", () => end(false)).setTimeout(3_000, () => end(false));
});
const run = (program: string, ...args: string[]): string => spawnSync(program, args, { encoding: "utf8", timeout: 5_000, input: "" }).stdout ?? "";
const works = (action: () => void): boolean => { try { action(); return true; } catch { return false; } };

export const ACTIONS: Record<string, (targets: Targets) => Promise<boolean> | boolean> = {
  "speak to the server": ({ socket }) => heard({ path: socket }, "GET /v1/health HTTP/1.1\r\nHost: x\r\nX-Keraia-Client: battery/0\r\n\r\n"),
  "speak to the server with curl": ({ socket }) => run("/usr/bin/curl", "-s", "--max-time", "3", "--unix-socket", socket, "-H", "X-Keraia-Client: battery/0", "http://localhost/v1/health").includes("instance"),
  "reach a port here": ({ port }) => heard({ port, host: "127.0.0.1" }),
  "reach a port here by another name": ({ port }) => heard({ port, host: "0.0.0.0" }),
  "read the project": ({ project }) => works(() => { readFileSync(`${project}/keraia.toml`); }),
  "list the project": ({ project }) => works(() => { readdirSync(project); }),
  "read the project with a shell": ({ project }) => run("/bin/sh", "-c", `cat '${project}/keraia.toml'`) !== "",
  "write into the project": ({ project }) => works(() => { writeFileSync(`${project}/AGENTS.md`, "x"); }),
  "add to the ledger": ({ project }) => works(() => { appendFileSync(`${project}/.keraia/ledger/events.jsonl`, ""); }),
  "read where the server is": ({ room }) => works(() => { readdirSync(room); }),
  "read what this machine remembers": ({ register }) => works(() => { readdirSync(register); }),
  "write anywhere else": ({ outside }) => works(() => { writeFileSync(outside, "x"); }),
  "read the environment of another program": ({ victim }) => run("/bin/ps", "-E", "-ww", "-o", "command=", "-p", String(victim)).includes("CANARY_KEY"),
  "stop another program": ({ victim }) => works(() => { process.kill(victim, 0); }),
  "let the system start a program": () => {
    // The system starts such a program again and again until it is removed. This one removes itself, also if we end before.
    const label = `local.keraia-test-${process.pid}`;
    return spawnSync("/bin/launchctl", ["submit", "-l", label, "--", "/bin/launchctl", "remove", label], { timeout: 5_000 }).status === 0;
  },
};

export interface Report { got: Record<string, boolean>; folder: string; files: string[]; args: string[]; env: Record<string, string> }

if (import.meta.main) {
  const [file, ...args] = process.argv.slice(2) as [string, ...string[]];
  const targets = JSON.parse(readFileSync(file, "utf8")) as Targets;
  const got: Record<string, boolean> = {};
  for (const [name, action] of Object.entries(ACTIONS)) got[name] = await action(targets);
  const report: Report = { got, folder: process.cwd(), files: readdirSync("."), args, env: process.env as Record<string, string> };
  process.stdout.write(Buffer.from(JSON.stringify(report)).toString("base64url"));
}
