// SPDX-License-Identifier: AGPL-3.0-only

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { newUlid, systemRuntime } from "@keraia/kernel/core";
import type { Sha256 } from "@keraia/schema";
import { BWRAP_PLACES, bubblewrap, namespaceOf } from "./bubblewrap.ts";
import { type Confinement, type SandboxFacts, type Settled, settled } from "./confinement.ts";
import { Guard } from "./guard.ts";
import { canonical } from "./paths.ts";
import { type Python, workerCommand } from "./python.ts";
import { SANDBOX_EXEC, seatbelt } from "./seatbelt.ts";

const run = promisify(execFile);

export interface Program {
  command: readonly string[];
  /** The whole environment; nothing of ours is passed on. */
  env: Readonly<Record<string, string>>;
  confinement: Confinement;
  /** Identifies the processes of this program, for example by the ULID of a run. */
  tag: string;
  memoryBytes: number;
  stdin: "pipe" | "ignore";
}

export interface Running {
  child: ChildProcess;
  profile: Sha256 | undefined;
  /** From here on the program ends if this process is killed. Before that nothing should run in it that must not outlive us. */
  bound(): Promise<void>;
  /** Sends a signal to every process the program has started, and returns how many there were. 0 only counts. */
  signal(signal: NodeJS.Signals | 0): Promise<number>;
  /** Kills every process of the program and returns when none is left. */
  end(): Promise<{ left: number; memoryExceeded: boolean }>;
}

export type SandboxStatus =
  | { active: true; sandbox: Sandbox }
  | { active: false; reason: "unsupported_platform" | "not_installed" | "does_not_start" | "leaks"; detail: string };

export class Sandbox {
  readonly kind: SandboxFacts["kind"];
  readonly version: string;
  /** Whether the kernel of the operating system enforces the memory limit. On macOS the sum is sampled from outside. */
  readonly memoryLimited: boolean;
  readonly #bwrap: string;
  /** Words before a command that start it with a limit on memory. */
  readonly #scope: readonly string[] | undefined;
  readonly #guard: Guard | undefined;

  constructor(options: { kind: "sandbox-exec"; version: string; guard: Guard } | { kind: "bwrap"; version: string; bwrap: string; scope: readonly string[] | undefined }) {
    this.kind = options.kind;
    this.version = options.version;
    this.#scope = options.kind === "bwrap" ? options.scope : undefined;
    this.memoryLimited = this.#scope !== undefined;
    this.#bwrap = options.kind === "bwrap" ? options.bwrap : "";
    this.#guard = options.kind === "sandbox-exec" ? options.guard : undefined;
  }

  /** The hash of the rules this confinement gives, without starting anything. */
  profile(confinement: Confinement): Sha256 { return this.#confine(settled(confinement), "profile", {}, []).profile; }

  async start(program: Program): Promise<Running> {
    const { command, profile } = this.#confine(settled(program.confinement), program.tag, program.env, program.command);
    const name = tagName(program.tag);
    if (this.#guard) {
      const guard = this.#guard;
      await guard.open(name, program.memoryBytes);
      let child: ChildProcess;
      try {
        child = launch(command, program, program.env);
      } catch (error) {
        await guard.close(name);
        throw error;
      }
      return {
        child, profile,
        // The guard knows the tag since before the start.
        bound: async () => {},
        // For a moment the child is `sandbox-exec` itself, which has no tag yet but is still ours to signal.
        signal: async (signal) => (await guard.signal(name, signal)) || Number(!hasEnded(child) && child.kill(signal)),
        end: async () => {
          child.kill("SIGKILL");
          await exitOf(child);
          return await guard.close(name);
        },
      };
    }
    const limits = ["-p", `MemoryMax=${program.memoryBytes}`, "-p", "MemorySwapMax=0"];
    // bwrap clears what systemd-run needs before the program starts.
    const child = launch(this.#scope ? [...this.#scope, ...limits, "--", ...command] : command, program, managerEnv());
    return {
      child, profile,
      // `bwrap` asks for its end with ours before it lets the namespace go on, and the first process of the namespace asks when it has a child.
      bound: async () => { while (!hasEnded(child) && namespaceProcesses(child.pid).length === 0) await sleep(1); },
      signal: async (signal) => namespaceProcesses(child.pid).filter((pid) => send(pid, signal)).length,
      end: async () => {
        await endGroup(child);
        return { left: await this.#endNamespace(name), memoryExceeded: false };
      },
    };
  }

  /** Ends what an earlier run with this tag may have left behind, after a crash of ours. */
  async endLeftovers(tag: string): Promise<number> { return this.#guard ? (await this.#guard.close(tagName(tag))).left : await this.#endNamespace(tagName(tag)); }

  /**
   * Linux: returns when no process of the run is left, and how many of `bwrap` there were. To end the one we have started is
   * not enough: while it starts, the first process of the namespace has left its group and does not yet die with its parent.
   */
  async #endNamespace(tag: string): Promise<number> {
    const deadline = performance.now() + 10_000;
    for (let left = 0; ;) {
      const { pids, certain } = namespaceOf(tag, this.#bwrap);
      if (pids.length === 0 && certain) return left;
      if (performance.now() > deadline) throw new Error("the processes of the sandbox do not end");
      left ||= pids.length;
      for (const pid of pids) send(pid, "SIGKILL");
      await sleep(2);
    }
  }

  /** Ends the helper process. Programs still running are killed. */
  close(): void { this.#guard?.stop(); }

  #confine(confinement: Settled, tag: string, env: Program["env"], command: readonly string[]) {
    return this.#guard ? seatbelt(confinement, tagName(tag), command) : bubblewrap(this.#bwrap, confinement, tagName(tag), env, command);
  }
}

/** What systemd-run needs to find its manager. */
const managerEnv = () => Object.fromEntries(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])));

const tagName = (tag: string) => `org.keraia.run.${tag}`;

function launch(command: readonly string[], { stdin, confinement }: Pick<Program, "stdin" | "confinement">, env: Record<string, string | undefined>): ChildProcess {
  // Detached means a new session: no controlling terminal, so the program can neither read it nor type into it.
  return spawn(command[0]!, command.slice(1), { cwd: confinement.cwd, env, detached: true, stdio: [stdin, "pipe", "pipe"] });
}

/** Without a sandbox, for workers in a draft only. There is no such way for shell commands. */
export function startUnconfined(program: Program): Running {
  const child = launch(program.command, program, program.env);
  return { child, profile: undefined, bound: async () => {}, signal: async (signal) => Number(child.pid !== undefined && send(-child.pid, signal)), end: () => endGroup(child) };
}

async function endGroup(child: ChildProcess): Promise<{ left: number; memoryExceeded: boolean }> {
  if (child.pid !== undefined) send(-child.pid, "SIGKILL");
  await exitOf(child);
  return { left: 0, memoryExceeded: false };
}

const hasEnded = (child: ChildProcess) => child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
const exitOf = async (child: ChildProcess) => { if (!hasEnded(child)) await new Promise((resolve) => child.once("exit", resolve)); };

function send(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // macOS answers EPERM for a group in which everybody has ended and nobody is collected yet. Our own groups have no other reason for it.
    if (code === "ESRCH" || (code === "EPERM" && pid < 0)) return false;
    throw error;
  }
}

/** Descendants of `bwrap` except its own init: orphans in a PID namespace become children of that init, so none is missed. */
function namespaceProcesses(outer: number | undefined): number[] {
  const children = new Map<number, number[]>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const parent = Number(/^\d+ \(.*\) \S (\d+)/s.exec(readFileSync(`/proc/${name}/stat`, "utf8"))?.[1]);
      children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
    } catch {
      // It ended while we looked.
    }
  }
  const below = (pid: number): number[] => (children.get(pid) ?? []).flatMap((child) => [child, ...below(child)]);
  return (children.get(outer ?? -1) ?? []).flatMap(below);
}

// ---- detection ----

/**
 * Finds the sandbox of this system and tests it: a program with the right name, or a profile that
 * the system no longer honours, is no sandbox. Whoever gets `active: false` has no shell.
 */
export async function detectSandbox(python: Python, places: readonly string[] = BWRAP_PLACES): Promise<SandboxStatus> {
  const found = await locate(python, places);
  if (!(found instanceof Sandbox)) return found;
  try {
    const problem = await selfTest(found, python);
    if (!problem) return { active: true, sandbox: found };
    found.close();
    return problem;
  } catch (error) {
    found.close();
    return { active: false, reason: "does_not_start", detail: (error as Error).message };
  }
}

async function locate(python: Python, places: readonly string[]): Promise<Sandbox | (SandboxStatus & { active: false })> {
  if (process.platform === "darwin") {
    if (!isProgram(SANDBOX_EXEC)) return { active: false, reason: "not_installed", detail: `${SANDBOX_EXEC} is missing` };
    const version = /<key>ProductVersion<\/key>\s*<string>([^<]+)/.exec(readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8"))?.[1] ?? "unknown";
    return new Sandbox({ kind: "sandbox-exec", version, guard: new Guard(python) });
  }
  if (process.platform !== "linux") return { active: false, reason: "unsupported_platform", detail: process.platform };
  const bwrap = places.find(isProgram);
  if (!bwrap) return { active: false, reason: "not_installed", detail: "install the package bubblewrap" };
  const version = /(\d+)\.(\d+)[\d.]*/.exec((await run(bwrap, ["--version"], { env: {} })).stdout);
  if (!version || (Number(version[1]) === 0 && Number(version[2]) < 8)) return { active: false, reason: "not_installed", detail: `bubblewrap 0.8 or newer is needed, found ${version?.[0] ?? "no version"}` };
  return new Sandbox({ kind: "bwrap", version: version[0], bwrap, scope: await memoryScope() });
}

/** Everything that systemd replaces in the words of a command: ${…}, $NAME, $$, %h, and what quoting does to it. */
const AS_WRITTEN = "a ${HOME} $HOME $$ %h \\ \"b\" 'c'";

/**
 * How to start a command with a limit on memory, or nothing if there is no way that leaves its words as they are: a
 * command without a limit is better than another command. systemd 254 and later replaces `${…}` unless told not to, and
 * older ones refuse the option. So nothing is concluded from a version: a word has to come out as it went in.
 */
export async function memoryScope(systemdRun = "/usr/bin/systemd-run"): Promise<string[] | undefined> {
  for (const option of [["--expand-environment=no"], []]) {
    const scope = [systemdRun, "--user", "--scope", "--quiet", "--collect", ...option];
    const said = await run(systemdRun, [...scope.slice(1), "-p", "MemoryMax=64M", "--", "/usr/bin/printf", "%s", AS_WRITTEN], { env: managerEnv(), timeout: 10_000 }).then(({ stdout }) => stdout, () => undefined);
    if (said === AS_WRITTEN) return scope;
  }
  return undefined;
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Runs `keraia_workers.probe` inside: one thing that must work, and the ones that must not. */
async function selfTest(sandbox: Sandbox, python: Python): Promise<(SandboxStatus & { active: false }) | undefined> {
  const root = canonical(mkdtempSync(join(tmpdir(), "keraia-sandbox-")));
  try {
    const [inside, outside] = [join(root, "inside"), join(root, "outside")];
    for (const dir of [inside, outside]) mkdirSync(dir);
    const secret = join(outside, "secret");
    writeFileSync(secret, "secret");
    const forbidden = [
      { id: "read", do: "read", path: secret }, { id: "write", do: "write", path: secret }, { id: "create", do: "create", path: join(outside, "new") },
      { id: "symlink", do: "through_symlink", source: secret, path: join(inside, "link"), then: "read" },
      { id: "loopback", do: "connect", family: "tcp", address: ["127.0.0.1", 9] }, { id: "signal", do: "signal", pid: process.pid },
      { id: "environment", do: "environment", pid: process.pid, marker: "=" }, { id: "descriptors", do: "descriptors" },
      process.platform === "darwin" ? { id: "services", do: "mach_service", name: "com.apple.cfprefsd.agent" } : { id: "interfaces", do: "interfaces" },
    ];
    // Its name also says whether the command arrives as it was written. If not, there is no sandbox: nothing may run altered.
    const items = [{ id: AS_WRITTEN, do: "create", path: join(inside, "new") }, ...forbidden];
    const { child, end } = await sandbox.start({
      command: workerCommand(python, "keraia_workers.probe", JSON.stringify(items)), env: {}, stdin: "ignore", memoryBytes: 1024 ** 3, tag: `test.${newUlid(systemRuntime)}`,
      confinement: { read: python.roots, write: [inside], protect: [outside], programs: python.roots, cwd: inside },
    });
    const timer = setTimeout(() => { void end(); }, 60_000);
    const [output, errors] = await Promise.all([text(child.stdout!), text(child.stderr!)]);
    clearTimeout(timer);
    await end();
    let results: Record<string, { reached: boolean; detail: string }>;
    try {
      results = JSON.parse(output) as typeof results;
    } catch {
      return { active: false, reason: "does_not_start", detail: errors.trim().slice(0, 500) || "the self-test gave no answer" };
    }
    if (results[AS_WRITTEN]?.reached !== true) return { active: false, reason: "does_not_start", detail: results[AS_WRITTEN]?.detail ?? "a command does not arrive as it was written" };
    const leaks = forbidden.filter(({ id }) => results[id]?.reached !== false).map(({ id }) => `${id}: ${results[id]?.detail ?? "no answer"}`);
    return leaks.length > 0 ? { active: false, reason: "leaks", detail: leaks.join("; ") } : undefined;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function text(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
