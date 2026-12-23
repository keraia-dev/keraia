// SPDX-License-Identifier: AGPL-3.0-only

// Runs an installed command-line client in a private, empty directory with an environment of our own, and reads one of its
// output streams line by line. The client ends with the attempt or with the session it serves, and with this process in any
// case, also when that is killed. Its directory goes with it: requests are kept there.

import { type ChildProcess, spawn } from "node:child_process";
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

/** Folders that go when this process ends in good order. The watcher of a client removes its folder in every case. */
const folders = new Set<string>();
process.on("exit", () => {
  for (const folder of folders) try { rmSync(folder, { recursive: true, force: true }); } catch { /* the others still have to go */ }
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
/** By the folder a client runs in. */
const spaces = new Map<string, Workspace>();
const watchers = new WeakMap<Workspace, Set<Writable>>();

export function makeWorkspace(): Workspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-cli-")));
  const home = join(root, "home");
  const work = join(root, "work");
  for (const path of [home, work, join(home, "tmp")]) mkdirSync(path, { mode: 0o700 });
  const space: Workspace = {
    root, home, work,
    dispose() {
      folders.delete(root);
      spaces.delete(work);
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      for (const watcher of watchers.get(space) ?? []) watcher.end("gone\n");
      watchers.delete(space);
    },
  };
  folders.add(root);
  spaces.set(work, space);
  return space;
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
}

/**
 * What outlives this process, whatever ends it: the system closes the pipe that only we hold open. Then it ends the client
 * and removes its folder. `$1` is the client, which leads a process group of its own, `$2` its folder, `$3` how many
 * twentieths of a second it gets to end by itself.
 *
 * The client alone is asked first and gets 5 s, because it may be renewing the login of the person. What it has started goes
 * after it, but never a program of the system: `security` may be waiting at a dialog, and when one was killed there, the
 * keychain of a person stayed locked. It ends when the dialog is answered. All of that happens once: later the number of
 * the client may belong to somebody else.
 */
const WATCHER = `
wait_for() { n=0; while [ "$n" -lt "$1" ] && kill -0 "$client" 2>/dev/null; do sleep 0.05; n=$((n+1)); done; }
others() { /bin/ps -axo pid=,pgid=,comm= | while read -r pid group name; do
  [ "$group" = "$client" ] && case $name in security|*/security|/usr/libexec/*|/usr/sbin/*|/System/*) ;; *) echo "$pid";; esac; done; }
end() {
  [ -z "$over" ] || return 0; over=1
  wait_for "$itself"; kill -TERM "$client" 2>/dev/null; wait_for 80; kill -KILL "$client" 2>/dev/null
  for how in TERM KILL KILL KILL KILL; do
    left=$(others); [ -n "$left" ] || return 0
    kill -$how $left 2>/dev/null; sleep 0.2
  done
}
client=$1 folder=$2 itself=$3 over=
while read -r word; do case $word in left) itself=0;; esac; end; case $word in gone) exit;; esac; echo ended; done
end; rm -rf -- "$folder"`;

export interface Started {
  child: ChildProcess;
  /** Its folder stays until the workspace is disposed of: it may have recorded something there. */
  stop(): Promise<void>;
}

/** Without a pipe of ours it does its work at once. */
function watch(client: number, folder: string, endsItselfMs: number) {
  const watcher = spawn("/bin/sh", ["-c", WATCHER, "keraia-watcher", String(client), folder, String(Math.ceil(endsItselfMs / 50))], { cwd: "/", env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"], detached: true, windowsHide: true });
  watcher.stdin.on("error", () => { /* it is gone: its end is heard of */ });
  // It does not keep this program alive once that has nothing else to do.
  watcher.unref();
  hold(watcher.stdin, false);
  hold(watcher.stdout, false);
  return watcher;
}
/** Whether this program goes on running for the sake of a client. */
export function keepsAlive(child: ChildProcess, yes: boolean): void { for (const one of [child, ...child.stdio]) if (one) hold(one, yes); }
const hold = (pipe: object, yes: boolean): void => { (pipe as Record<string, (() => void) | undefined>)[yes ? "ref" : "unref"]?.call(pipe); };

/**
 * Starts a client that outlives one answer, confined. It ends with `stop`, and when this process ends in any way. With
 * `endsItselfMs` it is given so long to end by itself once its input has ended, before anybody asks.
 */
export function startClient({ program, args, env, cwd, confinement, reach }: Pick<Command, "program" | "args" | "env" | "cwd" | "confinement" | "reach">, space: Workspace, { endsItselfMs = 0 }: { endsItselfMs?: number } = {}): Started {
  // Its own process group, by which one knows what it has started. A shell waits for one line before it becomes the
  // client: so none runs that nobody watches.
  const child = spawn("/bin/sh", ["-c", 'read -r _ && exec "$@"', "sh", ...confined(confinement, reach, [program, ...args])], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true });
  child.stdin.on("error", () => { /* it may stop reading; its answer then says why */ });
  const { pid } = child;
  if (pid === undefined) {
    const failed = new Promise<void>((resolve) => { child.once("error", () => resolve()); });
    return { child, stop: () => failed };
  }
  const watcher = watch(pid, space.root, endsItselfMs);
  const pipes = watchers.get(space) ?? new Set<Writable>();
  watchers.set(space, pipes.add(watcher.stdin));
  const ended = new Promise<void>((resolve) => { watcher.stdout.once("data", () => resolve()); });
  const over = new Promise<void>((resolve) => {
    child.once("exit", () => {
      // Its number is still its own now. What it has left behind goes at once.
      watcher.stdin.write("left\n");
      resolve();
    });
  });
  // Nobody could end the client any more when this program is killed. So another one ends it now.
  const lost = new Promise<void>((resolve) => {
    const replace = () => {
      if (child.exitCode === null && child.signalCode === null) watch(pid, space.root, 0).stdin.end("gone\n");
      resolve();
    };
    watcher.once("error", replace);
    watcher.once("exit", replace);
  });
  if (watcher.pid !== undefined) child.stdin.write("\n");
  let stopped: Promise<void> | undefined;
  return {
    child,
    stop: () => stopped ??= (async () => {
      hold(watcher.stdout, true);
      if (endsItselfMs > 0) child.stdin.end();
      watcher.stdin.write("stop\n");
      await Promise.race([ended, lost]);
      await over;
      hold(watcher.stdout, false);
    })(),
  };
}

/** No request and answer fill this much, however often a client repeats them. */
export const MAX_OUTPUT_BYTES = 2 ** 27;
/** So long nothing more has come from a client that has ended: then its answer is whole, whoever still holds its output open. */
const REST_MS = 300;

/** Yields lines until the stream ends. Leaving early stops the client and everything it started. */
export async function* runLines({ input, read, aside, ...command }: Command, signal: AbortSignal, alive: () => void = () => {}): AsyncGenerator<string, void, undefined> {
  if (signal.aborted) throw new Failure("aborted", "cancelled");
  const space = spaces.get(command.cwd);
  if (!space) throw new Error("a client runs in a workspace of its own");
  const { child, stop } = startClient(command, space);
  const exited = new Promise<void>((resolve) => { child.once("exit", () => resolve()); });
  const cancelled = () => {
    void stop();
    child[read]!.destroy(); // whoever still holds the other end
  };
  signal.addEventListener("abort", cancelled, { once: true });
  try {
    input(child.stdin!);
    child[read === "stdout" ? "stderr" : "stdout"]!.setEncoding("utf8").on("data", (text: string) => aside?.(text));
    yield* splitLines(child[read]!, alive, exited);
  } finally {
    signal.removeEventListener("abort", cancelled);
    await stop();
    for (const stream of child.stdio) stream?.destroy();
  }
}

/** Hands on every line of a client that goes on running. `size` is that of what has come, so that somebody can stop one that never ends. */
export function eachLine(stream: Readable, hear: (line: string) => void, size: (bytes: number) => void): void {
  const decoder = new TextDecoder();
  let parts: string[] = [];
  stream.on("data", (bytes: Uint8Array) => {
    size(bytes.byteLength);
    const lines = decoder.decode(bytes, { stream: true }).split("\n");
    for (const line of lines.slice(0, -1)) {
      const whole = parts.join("") + line;
      parts = [];
      hear(whole);
    }
    parts.push(lines.at(-1)!);
  });
}

/** Splits at line feeds only: `node:readline` also splits at U+2028, which JSON allows inside a string. */
async function* splitLines(stream: Readable, alive: () => void, exited: Promise<void>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let parts: string[] = [];
  let left = MAX_OUTPUT_BYTES;
  // The stream ends when the last one closes it, and that can be a program that the client has left behind.
  let [isOver, isLeftOpen, timer]: [boolean, boolean, ReturnType<typeof setTimeout> | undefined] = [false, false, undefined];
  const waitForRest = (before: number) => {
    // `setImmediate`: a busy event loop delivers the timer before output that is already here.
    timer = setTimeout(() => setImmediate(() => {
      if (isOver) return;
      if (left !== before || stream.readableLength > 0) return waitForRest(left);
      isLeftOpen = true;
      stream.destroy();
    }), REST_MS);
  };
  void exited.then(() => { if (!isOver) waitForRest(left); });
  try {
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
  } catch (error) {
    if (!isLeftOpen) throw error;
  } finally {
    isOver = true;
    clearTimeout(timer);
  }
  const rest = parts.join("") + decoder.decode();
  if (rest !== "") yield rest;
}
