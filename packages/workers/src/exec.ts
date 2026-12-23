// SPDX-License-Identifier: AGPL-3.0-only

// Shell commands of the model (spec 5.2, 7.2, 9.8). There is no way to run one without a sandbox:
// a `Shell` cannot be made without it.

import { execFile } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { hashJson } from "@keraia/kernel/core";
import type { ExecRun, Ulid, WorkManifest } from "@keraia/schema";
import { type Confinement, type SandboxFacts, protectedPaths } from "./confinement.ts";
import { type FileChange, type ManifestLimits, MANIFEST_LIMITS, compareManifests, scanFolder } from "./manifest.ts";
import { LayoutError, canonical, contains, projectFolder } from "./paths.ts";
import type { Python } from "./python.ts";
import type { Running, Sandbox } from "./sandbox.ts";

export interface ShellLimits {
  /** Between SIGTERM and SIGKILL. */
  graceMs: number;
  /** Kept from the start and from the end of each stream. */
  keepBytes: number;
  memoryBytes: number;
  fileBytes: number;
  /** Processes on top of those the user already runs. */
  processes: number;
  /** A command is not started, and is killed, when less than this is free on the volume. */
  freeBytes: number;
  manifest: ManifestLimits;
}
export const SHELL_LIMITS: ShellLimits = {
  graceMs: 3_000, keepBytes: 4 * 1024 ** 2, memoryBytes: 4 * 1024 ** 3, fileBytes: 1024 ** 3, processes: 256, freeBytes: 2 * 1024 ** 3, manifest: MANIFEST_LIMITS,
};

export type ShellErrorCode = "busy" | "path_forbidden" | "disk_low" | "manifest_failed" | "sandbox_failed";
export class ShellError extends Error {
  readonly code: ShellErrorCode;

  constructor(code: ShellErrorCode, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "ShellError";
    this.code = code;
  }
}

export interface ShellCommand {
  /** The ULID of `exec.started`. After a crash it finds the processes that are still running. */
  run: Ulid;
  command: string;
  /** A folder inside `work/`. */
  dir?: string;
  timeoutMs: number;
  abort?: AbortSignal;
}

/** Everything `exec.started` says besides the command. It is recorded before anything runs. */
export interface PreparedRun {
  facts: Pick<ExecRun, "dir" | "sandbox" | "env" | "timeoutMs" | "memoryLimited">;
  before: WorkManifest;
  /** Once, and not after `cancel`. */
  start(): Promise<FinishedRun>;
  /** Makes room for another command if this one will not run. Without effect after `start`. */
  cancel(): void;
}

export interface FinishedRun {
  /** Absent if the files could not be listed. `unlisted` says why, and `changes` is empty. */
  after?: WorkManifest;
  unlisted?: string;
  changes: FileChange[];
  exit?: number;
  signal?: string;
  /** Why we ended the command, if it did not end by itself. */
  stopped?: "timeout" | "aborted" | "disk_low" | "memory";
  timedOut: boolean;
  durationMs: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  truncated: boolean;
  /** Bytes of both streams that were not kept. */
  dropped: number;
  /** Processes still running when the command had ended. They were killed before `after` was taken. */
  leftovers: number;
}

/**
 * Waits for the word that the command may begin. If the server dies before it, the input ends, and there is no command.
 * Then it tightens limits only: a `ulimit` that fails means that a lower one is already in force. `-p` is the name of `-u` in dash.
 */
const WRAPPER = 'read -r word && [ "$word" = begin ] || exit 1; ulimit -c 0; ulimit -f "$1" 2>/dev/null; ulimit -t "$2" 2>/dev/null; ulimit -u "$3" 2>/dev/null || ulimit -p "$3" 2>/dev/null; exec /bin/sh -c "$4" </dev/null';

/** Folders of the project that no setting can open. The labels in `out/` and `bundles/` follow from verdicts of the auditor, which the agent must not see. */
const CLOSED = [".keraia", "out", "bundles"];

export function shellConfinement(project: string, library: readonly string[], python: Python, cwd = projectFolder(project, "work")): Confinement {
  const present = (name: string) => (lstatSync(join(project, name), { throwIfNoEntry: false }) ? [projectFolder(project, name)] : []);
  const closed = CLOSED.flatMap(present);
  for (const folder of library) if (closed.some((path) => contains(path, canonical(folder)))) throw new LayoutError(folder, "is closed to commands");
  return { read: [...python.roots, ...present("library"), ...library], write: [projectFolder(project, "work")], protect: [...protectedPaths(project), ...closed], programs: "any", cwd };
}

export class Shell {
  readonly #project: string;
  readonly #library: readonly string[];
  readonly #python: Python;
  readonly #sandbox: Sandbox;
  readonly #limits: ShellLimits;
  #busy = false;

  /** `library` lists folders outside the project that the user has configured as sources. */
  constructor(options: { project: string; library?: readonly string[]; python: Python; sandbox: Sandbox; limits?: Partial<ShellLimits> }) {
    this.#project = canonical(options.project);
    this.#library = options.library ?? [];
    this.#python = options.python;
    this.#sandbox = options.sandbox;
    this.#limits = { ...SHELL_LIMITS, ...options.limits };
  }

  /**
   * Checks the layout, records the state of `work/` and builds the environment, but runs nothing.
   * One command at a time: with two of them nobody could say which one changed a file.
   */
  async prepare(command: ShellCommand): Promise<PreparedRun> {
    if (this.#busy) throw new ShellError("busy", "another command is running in work/");
    this.#busy = true;
    try {
      return await this.#prepare(command);
    } catch (error) {
      this.#busy = false;
      if (error instanceof ShellError) throw error;
      if (error instanceof LayoutError) throw new ShellError("path_forbidden", error.message, error);
      throw new ShellError("manifest_failed", (error as Error).message, error);
    }
  }

  /** Kills what a command of an earlier server process has left running. To be called before `work/` is looked at. */
  endLeftovers(run: Ulid): Promise<number> { return this.#sandbox.endLeftovers(run); }

  /** What every command runs in, for `session.started`. */
  async sandbox(): Promise<{ active: true } & Pick<SandboxFacts, "kind" | "version">> { return { active: true, kind: this.#sandbox.kind, version: this.#sandbox.version }; }

  /** Every regular file of `work/` with its hash, without a command: for a start after a crash, and to judge a file somebody offers as a source. */
  async files(): Promise<WorkManifest> { return await scanFolder(projectFolder(this.#project, "work"), this.#limits.manifest, () => !this.#busy); }

  async #prepare(command: ShellCommand): Promise<PreparedRun> {
    const work = projectFolder(this.#project, "work");
    const names = (command.dir ?? "").split("/").filter((name) => name !== "" && name !== ".");
    if (names.includes("..") || command.dir?.startsWith("/")) throw new ShellError("path_forbidden", `not a folder inside work/: ${command.dir}`);
    for (const name of [".home", ".tmp"]) if (!lstatSync(join(work, name), { throwIfNoEntry: false })) mkdirSync(join(work, name), { mode: 0o700 });
    const [cwd, home, tmp] = [names, [".home"], [".tmp"]].map((parts) => {
      try {
        return projectFolder(this.#project, "work", ...parts);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ShellError("path_forbidden", `work/${parts.join("/")} does not exist`);
        throw error;
      }
    }) as [string, string, string];
    const confinement = shellConfinement(this.#project, this.#library, this.#python, cwd);
    const env = {
      PATH: [dirname(this.#python.executable), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
      LANG: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8", TZ: "UTC", HOME: home, TMPDIR: tmp, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", GIT_CONFIG_NOSYSTEM: "1",
    };
    await this.#checkDisk(work);
    const before = await scanFolder(work, this.#limits.manifest, () => true);
    const sandbox = { kind: this.#sandbox.kind, version: this.#sandbox.version, profile: this.#sandbox.profile(confinement) };
    let isOver = false;
    return {
      facts: { dir: relative(work, cwd) || ".", sandbox, env: hashJson(this.#portable(env)), timeoutMs: command.timeoutMs, memoryLimited: this.#sandbox.memoryLimited },
      before,
      start: async () => {
        if (isOver) throw new Error("a prepared command runs once");
        isOver = true;
        try {
          return await this.#run(command, confinement, env, work, before);
        } catch (error) {
          if (error instanceof ShellError) throw error;
          throw new ShellError(error instanceof LayoutError ? "path_forbidden" : "sandbox_failed", (error as Error).message, error);
        } finally {
          this.#busy = false;
        }
      },
      cancel: () => {
        if (isOver) return;
        isOver = true;
        this.#busy = false;
      },
    };
  }

  async #run(command: ShellCommand, confinement: Confinement, env: Record<string, string>, work: string, before: WorkManifest): Promise<FinishedRun> {
    const { graceMs, keepBytes, memoryBytes, fileBytes } = this.#limits;
    // Checked again: time has passed since `prepare`, and this is what the rules are built from.
    projectFolder(this.#project, "work");
    const cpuSeconds = Math.ceil(command.timeoutMs / 1000) * availableParallelism();
    // POSIX counts blocks of 512 bytes, the shell of macOS counts kilobytes.
    const limits = [String(Math.floor(fileBytes / (process.platform === "darwin" ? 1024 : 512))), String(cpuSeconds), String(await this.#processLimit())];
    const started = performance.now();
    const running = await this.#sandbox.start({ command: ["/bin/sh", "-c", WRAPPER, "sh", ...limits, command.command], env, confinement, tag: command.run, memoryBytes, stdin: "pipe" });
    const { child } = running;
    // It may end before it has read anything. Its end says so.
    child.stdin!.on("error", () => {});
    const [stdout, stderr] = [new KeptOutput(child.stdout!, keepBytes), new KeptOutput(child.stderr!, keepBytes)];
    const stop = Promise.withResolvers<void>();
    let stopped: FinishedRun["stopped"];
    let over = false;
    const stopFor = (why: NonNullable<FinishedRun["stopped"]>) => { stopped ??= why; stop.resolve(); };
    const timer = setTimeout(() => stopFor("timeout"), command.timeoutMs);
    const onAbort = () => stopFor("aborted");
    if (command.abort?.aborted) onAbort();
    command.abort?.addEventListener("abort", onAbort);
    const disk = setInterval(() => { this.#checkDisk(work).catch(() => stopFor("disk_low")); }, 200);
    try {
      const ended = new Promise<{ exit?: number; signal?: string }>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(signal === null ? { exit: code! } : { signal }));
      });
      await Promise.race([running.bound(), ended, stop.promise]);
      if (stopped === undefined) child.stdin!.end("begin\n");
      await Promise.race([ended, stop.promise]);
      clearTimeout(timer);
      const durationMs = Math.round(performance.now() - started);
      const leftovers = stopped ? 0 : await running.signal("SIGTERM");
      if (stopped) await running.signal("SIGTERM");
      if (stopped || leftovers > 0) await this.#grace(running, graceMs);
      const { memoryExceeded } = await running.end();
      over = true;
      if (memoryExceeded) stopped ??= "memory";
      const end = await ended;
      // Every writer is dead, so the pipes have ended or are about to.
      await Promise.race([Promise.all([stdout.ended, stderr.ended]), sleep(2_000)]);
      // The command has run. What is known of it does not depend on whether its files can be listed.
      const list = await scanFolder(work, this.#limits.manifest, () => true).then(
        (after) => ({ after, changes: compareManifests(before, after) }),
        (error: Error) => ({ unlisted: error.message, changes: [] }),
      );
      return {
        ...list, ...end, ...(stopped && { stopped }), timedOut: stopped === "timeout", durationMs,
        stdout: stdout.bytes(), stderr: stderr.bytes(), truncated: stdout.dropped + stderr.dropped > 0, dropped: stdout.dropped + stderr.dropped, leftovers,
      };
    } finally {
      clearTimeout(timer);
      clearInterval(disk);
      command.abort?.removeEventListener("abort", onAbort);
      if (!over) await running.end();
    }
  }

  /** Waits for the processes to end by themselves after SIGTERM. */
  async #grace(running: Running, graceMs: number): Promise<void> {
    const end = performance.now() + graceMs;
    while (performance.now() < end && (await running.signal(0)) > 0) await sleep(50);
  }

  /** The environment as recorded: the hash must not depend on, or betray, where the user keeps things. */
  #portable(env: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(env).map(([name, value]) => [name, value.replace(this.#project, "$PROJECT").replace(dirname(this.#python.executable), "$PYTHON")]));
  }

  async #checkDisk(work: string): Promise<void> {
    const { bavail, bsize } = await statfs(work);
    if (bavail * bsize < this.#limits.freeBytes) throw new ShellError("disk_low", `less than ${this.#limits.freeBytes} bytes are free on the volume of work/`);
  }

  /** macOS counts all processes of the user, so a fixed number would stop every command or none. A PID namespace starts at zero. */
  async #processLimit(): Promise<number> {
    if (process.platform !== "darwin") return this.#limits.processes;
    const { stdout } = await promisify(execFile)("/bin/ps", ["-U", String(process.getuid!()), "-o", "pid="], { env: {} });
    return stdout.trim().split("\n").length + this.#limits.processes;
  }
}

/** The first and the last part of a stream. Reading never stops, so a loud command runs on and memory stays bounded. */
class KeptOutput {
  readonly ended: Promise<void>;
  readonly #keep: number;
  readonly #head: Buffer[] = [];
  #headSize = 0;
  /** The end, written round and round, so that a flood leaves nothing behind for the collector. */
  #tail: Buffer | undefined;
  /** Bytes after the head. */
  #rest = 0;

  constructor(stream: NodeJS.ReadableStream, keep: number) {
    this.#keep = keep;
    stream.on("data", (chunk: Buffer) => this.#take(chunk));
    this.ended = new Promise((resolve) => {
      stream.once("end", resolve);
      stream.once("error", () => resolve());
      stream.once("close", resolve);
    });
  }

  #take(chunk: Buffer): void {
    const first = chunk.subarray(0, this.#keep - this.#headSize);
    if (first.length > 0) this.#head.push(Buffer.from(first));
    this.#headSize += first.length;
    const rest = chunk.subarray(first.length);
    if (rest.length === 0) return;
    this.#tail ??= Buffer.allocUnsafe(this.#keep);
    const last = rest.subarray(-this.#keep);
    const copied = last.copy(this.#tail, (this.#rest + rest.length - last.length) % this.#keep);
    last.copy(this.#tail, 0, copied);
    this.#rest += rest.length;
  }

  get dropped(): number { return Math.max(0, this.#rest - this.#keep); }

  /** The gap is marked without digits: numbers in this output are later compared with the text (D-NUM-RUN). */
  bytes(): Uint8Array {
    if (!this.#tail) return Buffer.concat(this.#head);
    if (this.dropped === 0) return Buffer.concat([...this.#head, this.#tail.subarray(0, this.#rest)]);
    const begin = this.#rest % this.#keep;
    return Buffer.concat([...this.#head, Buffer.from("\n[part of the output was not kept]\n"), this.#tail.subarray(begin), this.#tail.subarray(0, begin)]);
  }
}
