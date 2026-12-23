// SPDX-License-Identifier: AGPL-3.0-only

// Runs an installed command-line client in a private, empty directory with an environment of our
// own, and reads one of its output streams line by line. The client dies with the attempt, or with
// this process, and its directory goes with it: requests are kept there.

import { spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { Failure, ProviderConfigError } from "../failure.ts";
import { type Confinement, type Reach, confined } from "./confine.ts";

export type Env = Record<string, string | undefined>;

/** Finds the program on the PATH: a shell function or alias of the same name does not count. */
export function findProgram(name: string, env: Env): string {
  for (const directory of (env["PATH"] ?? "").split(delimiter).filter(isAbsolute)) {
    const path = join(directory, name);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch { /* not here */ }
  }
  throw new ProviderConfigError(`${name} is not installed, or not on the PATH`);
}

/** Changes when the client is updated, so that its isolation is checked again. */
export function fingerprint(program: string): string {
  const path = realpathSync(program);
  const { size, mtimeMs } = statSync(path);
  return `${path}:${size}:${mtimeMs}`;
}

/** Only what a program needs to start. Whatever else is set on this machine stays out. */
export function baseEnv(env: Env, home: string, { network }: { network: boolean }): Record<string, string> {
  const pass = ["PATH", "SystemRoot", ...(network ? ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"] : [])];
  return {
    ...Object.fromEntries(pass.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]]))),
    HOME: home, TMPDIR: join(home, "tmp"), TZ: "UTC", LANG: "en_US.UTF-8", TERM: "dumb",
  };
}

/** What has to be undone if this process ends in the middle of an attempt, the last first. A signal that kills it leaves no time for that. */
const unfinished = new Set<() => void>();
process.on("exit", () => {
  for (const undo of [...unfinished].reverse()) try { undo(); } catch { /* the others still have to be undone */ }
});

export interface Workspace {
  /** Holds both, and nothing else. */
  root: string;
  /** The home directory the client sees; ours alone. */
  home: string;
  /** Where it runs: empty. */
  work: string;
  dispose(): void;
}

export function makeWorkspace(): Workspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-cli-")));
  const home = join(root, "home");
  const work = join(root, "work");
  for (const path of [home, work, join(home, "tmp")]) mkdirSync(path, { mode: 0o700 });
  const dispose = () => {
    unfinished.delete(dispose);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  unfinished.add(dispose);
  return { root, home, work, dispose };
}

/** Every start says what it is confined to. There is no way to start a client without that. */
export interface Command {
  program: string;
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  confinement: Confinement;
  reach: Reach;
  /** Writes what the client is to read, now or later, and ends it once there is no more. */
  input: (stdin: Writable) => void;
  /** Which stream holds the protocol. */
  read: "stdout" | "stderr";
  /** Gets the other stream, which must be drained in any case. */
  aside?: (text: string) => void;
  /** It ends by itself once its input ends, and is left to do so: it may be renewing a login, and the old one no longer works. */
  unhurried?: boolean;
}

/** Between asking a client to stop and making it. */
const GRACE_MS = 300;
const UNHURRIED_MS = 60_000;
/** No request and answer fill this much, however often a client repeats them. */
const MAX_OUTPUT_BYTES = 2 ** 27;

/** Yields lines until the stream ends. Leaving early stops the client and everything it started. */
export async function* runLines({ program, args, env, cwd, confinement, reach, input, read, aside, unhurried = false }: Command, signal: AbortSignal, alive: () => void = () => {}): AsyncGenerator<string, void, undefined> {
  if (signal.aborted) throw new Failure("aborted", "cancelled");
  // Its own process group, so that helpers of the client can be stopped with it.
  const [first, ...rest] = confined(confinement, reach, [program, ...args]);
  const child = spawn(first, rest, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true });
  // Not `close`: that waits for everyone who still holds a pipe, and a helper can have left the group.
  const exited = new Promise<void>((resolve) => {
    child.once("error", () => resolve());
    child.once("exit", () => resolve());
  });
  const send = (name: NodeJS.Signals) => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, name);
    } catch { /* already gone */ }
  };
  const kill = () => send("SIGKILL");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (unhurried) child.stdin.end();
    else send("SIGTERM");
    timer ??= setTimeout(kill, unhurried ? UNHURRIED_MS : GRACE_MS);
  };
  const cancelled = () => {
    stop();
    if (!unhurried) child[read].destroy(); // whoever still holds the other end
  };
  if (!unhurried) unfinished.add(kill);
  signal.addEventListener("abort", cancelled, { once: true });
  try {
    child.stdin.on("error", () => { /* it may stop reading; its answer then says why */ });
    input(child.stdin);
    child[read === "stdout" ? "stderr" : "stdout"].setEncoding("utf8").on("data", (text: string) => aside?.(text));
    yield* splitLines(child[read], alive);
  } finally {
    signal.removeEventListener("abort", cancelled);
    stop();
    await exited;
    clearTimeout(timer);
    kill(); // helpers that outlived it
    unfinished.delete(kill);
    for (const stream of child.stdio) stream?.destroy();
  }
}

/** Splits at line feeds only: `node:readline` also splits at U+2028, which JSON allows inside a string. */
async function* splitLines(stream: Readable, alive: () => void): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let parts: string[] = [];
  let left = MAX_OUTPUT_BYTES;
  for await (const bytes of stream) {
    alive();
    left -= (bytes as Uint8Array).byteLength;
    if (left < 0) throw new Failure("malformed_output", "the client said far more than an answer can hold");
    const lines = decoder.decode(bytes as Uint8Array, { stream: true }).split("\n");
    for (const line of lines.slice(0, -1)) {
      yield parts.join("") + line;
      parts = [];
    }
    parts.push(lines.at(-1)!);
  }
  const rest = parts.join("") + decoder.decode();
  if (rest !== "") yield rest;
}
