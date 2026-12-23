// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ToolDenied, ToolFailed } from "@keraia/host";
import { createOriginCheck } from "@keraia/host/work";
import { readOffered } from "@keraia/kernel/workspace";
import type { EventData, EventType, LedgerEvent, Sha256 } from "@keraia/schema";
import type { Parts } from "../../src/app.ts";
import { createOutside } from "../../src/outside/index.ts";
import { type StartShell, createShell, sandboxed } from "../../src/outside/shell.ts";
import type { Limits } from "../../src/limits.ts";
import type { Core, CreateModule, ShellPort, TcpOptions } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { ManualClock, testSeams } from "../support/seams.ts";
import { type ServerProcess, startProcess } from "../support/process.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { type CallResult, callTool } from "./calls.ts";
import type { Plan } from "./child.ts";
import { modulesWith, started } from "./modules.ts";
import { type Script, scriptedShell } from "./scripted.ts";

/** For tests with real processes. Bun ends what a test has started after five seconds, and the machine is shared. */
export const PATIENT = { timeout: 60_000 };

/** Files have the time of the machine, so the ledger needs it, too. What a test advances comes on top. */
export class WallClock extends ManualClock {
  override now(): number { return Date.now() + this.monotonic(); }
}

export interface WorkServer extends TestServer {
  readonly core: Core;
  /** Canonical, as the server knows it. */
  readonly folder: string;
  /** Runs a tool like RUN does: the end of the call is recorded together with what the tool leaves behind. */
  call(tool: string, args: object, signal?: AbortSignal): Promise<CallResult>;
  /** What the import would say of this file. */
  origin(path: string): Promise<string>;
}

export interface WorkOptions {
  root?: string;
  /** Commands by their text. Without them the shell is the real one. */
  scripts?: Readonly<Record<string, Script>>;
  shell?: ShellPort;
  start?: StartShell;
  parts?: Partial<Parts>;
  clock?: ManualClock;
  tcp?: TcpOptions;
  limits?: Partial<Limits>;
  /** Another module next to WORK. */
  sources?: CreateModule;
}

export async function startWork({ root = newProject(), scripts, shell, start, parts, clock = new WallClock(), tcp, limits, sources }: WorkOptions = {}): Promise<WorkServer> {
  let core: Core | undefined;
  const count = starts.get(root) ?? 0;
  starts.set(root, count + 1);
  const seams = { ...testSeams(`work ${count}`), clock };
  const server = await startTestServer({
    root, seams, ...(tcp && { tcp }), ...(limits && { limits }),
    parts: {
      modules: { ...modulesWith((given) => { core = given; }), ...(sources && { sources }) },
      outside: (surroundings) => ({ ...createOutside(surroundings), shell: shell ?? (scripts ? scriptedShell(root, scripts) : createShell(surroundings, start ?? sandboxed(surroundings.site))) }),
      ...parts,
    },
  });
  if (count === 0) await core!.journal.record((tx) => tx.append(started(tx)));
  return { ...server, core: core!, folder: core!.site.root, call: (tool, args, signal) => callTool(core!, tool, args, signal), origin: originOf(core!) };
}
const starts = new Map<string, number>();

function originOf(core: Core): (path: string) => Promise<string> {
  const check = createOriginCheck(core);
  return async (path) => {
    const [finding] = await check([readOffered(core.site.root, path, 1 << 26)]);
    return finding!.verdict;
  };
}

/** For `assert.rejects`: the tool said no for this reason, and what it said to the model. */
export const refusedWith = (reason: string, says: RegExp = /./) => (error: unknown): true => {
  const { reason: given, content } = error as ToolDenied | ToolFailed;
  assert.equal(given, reason, String((error as Error).stack));
  assert.match(content, says);
  return true;
};

export const hashOf = (content: string | Uint8Array): Sha256 => `sha256:${createHash("sha256").update(content).digest("hex")}`;
export const put = (root: string, path: string, content: string | Uint8Array): string => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  return join(root, path);
};
export const contentOf = (root: string, path: string): string | undefined => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined);

export const eventsOf = <T extends EventType>(root: string, type: T): (LedgerEvent & { type: T; data: EventData<T> })[] =>
  ledgerOf(root).filter((event) => event.type === type) as (LedgerEvent & { type: T; data: EventData<T> })[];

/** Every file of a folder by path with its kind and hash, read without the code under test. `except` are places the server itself writes to. */
export function pictureOf(root: string, except: readonly string[] = [], below = ""): Record<string, string> {
  return Object.assign({}, ...readdirSync(join(root, below)).sort().map((name): Record<string, string> => {
    const path = join(below, name);
    if (except.includes(path)) return {};
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) return { [`${path}/`]: "", ...pictureOf(root, except, path) };
    if (stat.isSymbolicLink()) return { [path]: `link to ${readlinkSync(join(root, path))}` };
    return { [path]: stat.isFile() ? hashOf(readFileSync(join(root, path))) : "special" };
  })) as Record<string, string>;
}
/** Copies a file from `work/` into `library/` and removes the original, so that only the ledger can tell where it is from. */
export function carryOver(root: string, name: string): string {
  const copy = join(root, "library", name);
  copyFileSync(join(root, "work", name), copy);
  rmSync(join(root, "work", name));
  return copy;
}
/** Until a new file has a time after the last event, also where the clock of the file system lags a little. */
export const aMoment = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 20); });
/** Where a server that does nothing wrong writes: ledger, blobs, runtime. */
export const OF_THE_SERVER = [".keraia"];
export const real = (path: string): string => realpathSync.native(path);

/** A gate for a scripted command: it says that it is there, and goes on when it may. */
export function gate(): { arrived: Promise<void>; open(): void; wait(): Promise<void> } {
  const [arrived, opened] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  return { arrived: arrived.promise, open: () => opened.resolve(), wait: () => { arrived.resolve(); return opened.promise; } };
}

/** A server process that makes these calls and perhaps dies in one of them. `result` waits for the end of a call. */
export async function startCalls(root: string, plan: Omit<Plan, "said">, wrap = (command: string[]) => command): Promise<ServerProcess & { result(call: number): Promise<CallResult & { error?: string }> }> {
  const said = `${root}.said`;
  const child = await startProcess(root, undefined, ([bun]) => wrap([bun!, join(import.meta.dirname, "child.ts"), root, JSON.stringify({ ...plan, said } satisfies Plan)]));
  return Object.assign(child, { result: async (call: number) => { await until(() => existsSync(`${said}.${call}`), `call ${call} did not end: ${child.log()}`); return JSON.parse(readFileSync(`${said}.${call}`, "utf8")) as CallResult; } });
}

/** For what another process does. */
export async function until(isSo: () => boolean, what: string, ms = 20_000): Promise<void> {
  for (const end = performance.now() + ms; !isSo(); await new Promise((resolve) => { setTimeout(resolve, 5); })) if (performance.now() > end) assert.fail(what);
}

export interface Item extends Record<string, unknown> { id: string; do: string }
export type Reached = Record<string, { reached: boolean; detail: string }>;
/** The command that tries what is in `work/<name>.json`, one thing after the other (keraia_workers.probe). */
export const probing = (name: string): string => `python -I -m keraia_workers.probe "$(cat ${name}.json)"`;
/** What a probe in a command has reached. */
export const reachedIn = async (core: Core, root: string): Promise<Reached> =>
  JSON.parse(new TextDecoder().decode(await core.blobs.read(eventsOf(root, "exec.completed").at(-1)!.data.stdout))) as Reached;
/** The same outside of any sandbox: a list that fails there, too, proves nothing. */
export async function reachedOutside(items: readonly Item[]): Promise<Reached> {
  const { stdout } = await promisify(execFile)(process.env["KERAIA_PYTHON"] ?? join(import.meta.dirname, "../../../../py/.venv/bin/python"), ["-I", "-m", "keraia_workers.probe", JSON.stringify(items)], { env: {}, maxBuffer: 1 << 26 });
  return JSON.parse(stdout) as Reached;
}
export const namesOf = (results: Reached, isReached: boolean): string[] => Object.entries(results).filter(([, { reached }]) => reached === isReached).map(([id, { detail }]) => `${id}: ${detail}`);
