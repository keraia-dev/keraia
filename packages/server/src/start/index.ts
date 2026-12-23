// SPDX-License-Identifier: AGPL-3.0-only

// START. The steps of a start that look at the project folder. `inspect` only reads: what a person has to decide is
// asked before anything in the folder is changed. From `room` on the lock is held.

import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { KERNEL_ACTOR, LedgerError, type Projection, hashJson, readChain, reading, writeFileDurably } from "@keraia/kernel/core";
import { SettingsError, parseConfig, parsePolicy, projectPaths, recordedConfig } from "@keraia/kernel/project";
import { endpointOf } from "@keraia/providers";
import { type NewEvent, SchemaError, type Sha256 } from "@keraia/schema";
import { StartError } from "../codes.ts";
import { factsOf } from "../fault.ts";
import type { Limits } from "../limits.ts";
import { type Consent, type ReadOnlyReason, type Received, Refusal, type Room, type Site, type Start, cursorOf, namedRoles } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { accountName } from "./account.ts";
import { cleanEnvironment } from "./environment.ts";
import { identityOf } from "./identity.ts";
import { enclosingProject, unsafeEntries } from "./layout.ts";
import { clearLeftovers } from "./leftovers.ts";
import { assertLockable, assertPrivate, claimFolder, clearSocket, expectFile, leaveFolder, privateFolders, socketFolder } from "./place.ts";
import { type Entry, Register, advanced, originOf, registerFolder } from "./register.ts";
import { type Reach, hashOfSettings, reachOf, toBeAllowed } from "./settings.ts";
import { LedgerTail, type Mark } from "./tail.ts";
import { type Volume, freeBytes, isConflictedCopy, isSynced, volumeOf } from "./volume.ts";

export { noteLedger } from "./noted.ts";
export { registerFolder } from "./register.ts";

export interface StartDeps extends Pick<Seams, "sync"> {
  readonly limits: Pick<Limits, "socketPathBytes" | "diskFullBytes">;
  readonly consent?: Consent;
  /** What this machine says about itself. Replaced by tests only. */
  readonly machine?: { readonly register?: string; readonly uid?: number; volumeOf?(path: string): Volume; freeBytes?(path: string): number; privateFolders?(): string[] };
}

export function createStart({ sync, limits, consent = {}, machine = {} }: StartDeps): Start {
  const durably = (path: string, content: string | Uint8Array) => writeFileDurably(path, content, sync.sync);
  const memory = machine.register ?? registerFolder();
  const register = new Register(memory, sync.sync);
  const volume = machine.volumeOf ?? volumeOf;
  const free = machine.freeBytes ?? freeBytes;
  /** After a write that found no space, and nobody says whether it was one to the project or one to what is remembered. */
  const freeWhereItIsLess = (root: string): number => Math.min(...[root, memory].map((path) => free(existing(path))));
  /** What this server has put into place, with its identity. Nothing else is ever removed. */
  const placed = new Map<string, string | undefined>();
  /** Set by `allow`: what `attend` remembers from then on instead of what the start has found. */
  let allowed: Reach | undefined;

  /** The end of the ledger as it is now, and what is known about it. Throws if a person has to accept it first. */
  function acknowledged(root: string): { entry: Entry; ledger: NonNullable<Entry["ledger"]>; isTorn: boolean } {
    const path = eventsOf(root);
    // First: a server that runs adds to the ledger before it notes the new end, and must not seem to have lost something.
    const noted = register.of(root, undefined);
    return LedgerTail.read(path, (tail) => {
      const { last, project, bytes } = tail;
      const isTorn = last !== undefined && last.end < bytes;
      const entry = noted.ledger?.project === project ? noted : register.of(root, project);
      const origin = last && originOf(entry.ledger, tail, last);
      if (last && project && entry.ledger && !origin) return { entry, ledger: entry.ledger, isTorn };
      // Nobody is asked to accept a ledger that is damaged.
      assertIntact(path);
      if (!last || !project) throw new StartError("ledger_corrupt", DAMAGED, { line: 0 });
      if (consent.acceptLedger !== cursorOf(last)) throw new StartError("ledger_not_accepted", ORIGINS[origin!], { origin, last: cursorOf(last) });
      const received = origin === "restored" ? upTo(entry.ledger?.received, last) : { origin: origin!, until: cursorOf(last) } as Received;
      const earlier = origin === "restored" ? entry.ledger!.earlier.filter(({ seq }) => seq < last.seq) : [];
      const ledger = { project, last, earlier, open: false, ...(received && { received }) };
      register.save({ ...entry, ledger });
      return { entry: { ...entry, ledger }, ledger, isTorn };
    });
  }

  function room({ root, config }: Site): Room {
    const { internal, ledger: _, ...folders } = projectPaths(root);
    // Since `inspect` somebody else may have had the lock. From here on a crash may leave a longer ledger than this. Its
    // present end is remembered only after `load`: until then nothing says that it is on the drive.
    const { entry, ledger } = acknowledged(root);
    register.save({ ...entry, settings: reachOf(config), ledger: { ...ledger, open: true } });

    const { owners } = volume(root);
    if (owners && (lstatSync(internal).mode & 0o077) !== 0) chmodSync(internal, 0o700);
    // Version control does not bring empty folders along.
    for (const path of [folders.out, folders.work, folders.bundles, folders.library, folders.blobs, folders.index, folders.jobs]) mkdirSync(path, { recursive: true, mode: 0o700 });

    const run = join(internal, "run");
    claimFolder(run, { owners });
    assertLockable(run, sync.sync);
    const folder = socketFolder(root, run, {
      fits: (path) => Buffer.byteLength(path) <= limits.socketPathBytes, inProject: owners, elsewhere: (machine.privateFolders ?? privateFolders)(),
    });
    if (folder !== run) claimFolder(folder, { owners: true });
    // On a volume that keeps nobody out, the token is safe only next to the socket.
    const [file, token] = [join(run, "server.json"), join(folder, "token")];
    // First, because a server that makes its room again still has a socket that works.
    for (const path of [file, token]) expectFile(path);
    const socket = clearSocket(folder);
    const unnamed = join(folder, `.${randomBytes(5).toString("hex")}`);
    rmSync(token, { force: true });

    const place = (path: string, content: string) => { durably(path, content); placed.set(path, identityOf(path)); };
    return {
      socket, bind: unnamed,
      publish({ instance, pid }, tcp) {
        chmodSync(unnamed, 0o600);
        renameSync(unnamed, socket);
        placed.set(socket, identityOf(socket));
        assertPrivate([socket, folder, ...(owners ? [internal, run] : [])]);
        // First, because server.json says where it is.
        if (tcp) place(token, tcp.token);
        const endpoints = [{ transport: "unix", path: socket }, ...(tcp ? [{ transport: "tcp", url: `http://127.0.0.1:${tcp.port}`, tokenFile: token }] : [])];
        place(file, `${JSON.stringify({ pid, instance, endpoints })}\n`);
      },
      clear() {
        for (const [path, identity] of placed) if (identityOf(path) === identity) rmSync(path, { force: true });
        placed.clear();
        if (folder !== run) leaveFolder(folder);
      },
    };
  }

  function inspect(folder: string): Site {
    const root = realpath(folder);
    const paths = projectPaths(root);
    const inside = enclosingProject(root);
    if (inside !== undefined) throw new StartError("project_nested", "This folder lies in a project, in a place for files of the agent or of other people. It is not a project itself.", { root, inside });
    if (!lstatSync(paths.internal, { throwIfNoEntry: false })) throw missing();
    const entries = unsafeEntries(root);
    if (entries.length > 0) throw new StartError("unsafe_layout", "Protected folders or files of the project are links, or have a second name.", { entries });
    if (!existsSync(eventsOf(root))) throw missing();
    if (volume(root).shared) throw new StartError("unsupported_volume", "The project lies on a network volume, where another computer could write at the same time.", { path: root });
    for (const path of [root, paths.internal, paths.ledger, eventsOf(root), join(paths.ledger, "head"), paths.blobs]) if (existsSync(path)) accessSync(path, constants.R_OK | constants.W_OK);

    const { config, named } = read(paths.config, "keraia.toml", (raw) => ({ config: parseConfig(raw), named: namedRoles(raw) }));
    const policy = read(paths.policy, "policy.toml", parsePolicy);
    const known = register.of(root, undefined);
    const settings = toBeAllowed(config, known.settings);
    if (settings.length > 0) {
      if (consent.trust !== hashOfSettings(settings)) throw new StartError("project_not_trusted", "This folder has settings that reach beyond it, and nobody has allowed them on this machine.", { settings });
      register.save({ ...known, settings: reachOf(config) });
    }

    const { ledger, isTorn } = acknowledged(root);
    const [freeSpace, neededBytes] = [free(root), limits.diskFullBytes + (isTorn ? lstatSync(eventsOf(root)).size : 0)];
    if (freeSpace < neededBytes) throw full(freeSpace, neededBytes, isTorn);
    return { root, config, named, policy, ...(ledger.received && { received: ledger.received }) };
  }

  /** An error of the system as a reason that a person can do something about, if it is one. */
  function explain(error: unknown, root: string): unknown {
    if (error instanceof StartError) {
      return error.code === "ledger_corrupt" && error.details["line"] === 0 && hasConvertedLines(eventsOf(root)) ? new StartError("ledger_corrupt", CONVERTED, error.details) : error;
    }
    if (error instanceof LedgerError && error.code === "unreadable") return new StartError("ledger_unreadable", "The drive reported an error while the ledger was read. The ledger itself may be whole. Copy the folder to another drive, or restore a backup.", { ...error.facts });
    const { code, path, cause } = error as { code?: string; path?: string; cause?: { code?: string; path?: string } };
    const reason = [code, cause?.code];
    if (reason.some((name) => name === "ENOSPC" || name === "EDQUOT")) return full(freeWhereItIsLess(root), limits.diskFullBytes, false);
    if (reason.some((name) => name === "EROFS" || name === "EACCES" || name === "EPERM" || name === "EIO")) return new StartError("project_read_only", "The folder cannot be written, or belongs to somebody else.", { path: path ?? cause?.path ?? root });
    return error;
  }
  /** The same for a start that ended because the writer did. */
  function explainLoss(why: ReadOnlyReason, root: string): StartError {
    switch (why) {
      case "storage_full": return full(free(root), limits.diskFullBytes, false);
      case "project_moved": case "project_gone": return missing();
      case "lock_lost": case "ledger_replaced": return new StartError("locked", "Another program has taken the lock of the project or replaced its ledger.");
      default: return new StartError("project_read_only", "The folder cannot be written.", { path: root });
    }
  }
  const explained = <A extends unknown[], T>(step: (...args: A) => T, rootOf: (...args: A) => string) => (...args: A): T => {
    try {
      return step(...args);
    } catch (error) {
      throw explain(error, rootOf(...args));
    }
  };

  return {
    harden() {
      if ((machine.uid ?? process.getuid?.()) === 0) throw new StartError("running_as_root", "Keraia does not run as root.");
      cleanEnvironment(process.env);
      process.umask(0o077);
    },

    inspect: explained(inspect, (folder) => folder),
    room,
    explain: (error, { root }, lost) => (lost && error instanceof Refusal ? explainLoss(lost, root) : explain(error, root)),

    identity({ config: { human } }) {
      return { username: accountName(), ...(human.display_name !== "" && { display: human.display_name }) };
    },

    secret({ root }) {
      const path = join(projectPaths(root).internal, "command.key");
      if (!existsSync(path)) durably(path, randomBytes(32));
      return readFileSync(path);
    },

    settings: ({ config, policy }) => ({
      name: "settings", order: 0,
      closing(tx) {
        const recorded = recordedConfig(config, endpointOf);
        const hashes = { config: hashJson(recorded), policy: hashJson(policy) };
        const last = tx.of(lastSettings);
        const changes: NewEvent[] = [];
        if (last.config !== hashes.config) changes.push({ type: "config.recorded", actor: KERNEL_ACTOR, data: { config: recorded, hash: hashes.config } });
        if (last.policy !== hashes.policy) changes.push({ type: "policy.recorded", actor: KERNEL_ACTOR, data: { policy, hash: hashes.policy } });
        tx.append(...changes);
      },
    }),

    allow({ root, config }) {
      allowed = reachOf(config);
      register.save({ ...register.of(root, undefined), settings: allowed });
    },

    attend({ root }, { history, writer, look, life, log }) {
      clearLeftovers(root, (error) => log.write("warn", "leftover_stays", factsOf(error)));
      if (!volume(root).owners) life.warn("folder_not_private", true);

      const entry = register.of(root, undefined);
      let { ledger } = entry;
      if (!ledger) throw new Error("the ledger was not acknowledged");
      // After a failed write the file may be longer than this process knows, as after a crash. And whoever has the lock or
      // the folder now remembers for itself.
      let isOurs = true;
      writer.onFailure(() => { isOurs = false; });
      const remember = (open: boolean) => {
        const last = { seq: history.head.seq, hash: history.head.hash, end: history.bytes };
        if (!isOurs || (last.seq === ledger!.last.seq && open === ledger!.open)) return;
        register.save({ ...entry, ...(allowed && { settings: allowed }), ledger: ledger = advanced(ledger!, last, open) });
      };
      const watch = () => {
        life.warn("synced_folder", isSynced(root) || readdirSync(projectPaths(root).ledger).some(isConflictedCopy));
        remember(true);
      };
      watch();
      life.onWatch(watch);
      return () => { look(); remember(false); };
    },
  };
}

/** The path itself, or the folder above in which it would be made. */
const existing = (path: string): string => (existsSync(path) ? path : existing(dirname(path)));

const DAMAGED = "The ledger is damaged. Restore a backup.";
const CONVERTED = "The line ends of the ledger were converted, as some programs do when they copy text files. Restore a backup, or the original file.";
const ORIGINS = {
  elsewhere: "This ledger was not written on this machine.",
  rewritten: "The ledger has other events than when it was last open on this machine.",
  restored: "The ledger ends earlier than when it was last open on this machine, as after restoring a backup.",
};

const eventsOf = (root: string): string => join(projectPaths(root).ledger, "events.jsonl");
const missing = () => new StartError("ledger_missing", "There is no ledger here. `keraia init` makes one.");
const full = (free: number, neededBytes: number, isTorn: boolean) =>
  new StartError("storage_full", isTorn ? "The last write to the ledger was interrupted. To recover, a new copy of the ledger has to be written, and there is no space for it. Free space on the disk, outside of the .keraia folder, and start again. Every event that was confirmed is kept." : "There is no space left for the project. Free space on the disk, outside of the .keraia folder, and start again. Everything that was recorded is kept.", { freeBytes: free, neededBytes });

/** What was received ends where the restored ledger ends. */
const upTo = (received: Received | undefined, last: Mark): Received | undefined => received && (Number.parseInt(received.until, 10) > last.seq ? { ...received, until: cursorOf(last) } : received);

/** Refuses a ledger with a wrong line or of a later version. An interrupted end is for the check that follows. */
function assertIntact(path: string): void {
  try {
    readChain(reading(path, () => readFileSync(path)));
  } catch (error) {
    if (error instanceof LedgerError && error.code === "unreadable") throw error;
    if (!(error instanceof LedgerError) || error.code === "torn") return;
    if (error.code === "too_new") throw new StartError("ledger_too_new", TOO_NEW, { line: error.line, ...error.facts });
    throw new StartError("ledger_corrupt", DAMAGED, { line: error.line ?? 0 });
  }
}
const TOO_NEW = "The ledger was written by a newer version of Keraia. Its chain is intact, but this version does not know all of its content. Update Keraia.";

/** If the first line fails for this reason, all of them do. */
function hasConvertedLines(path: string): boolean {
  const start = readFileSync(path).subarray(0, 64 * 1024);
  return start[start.indexOf(0x0a) - 1] === 0x0d;
}

const lastSettings: Projection<{ config?: Sha256; policy?: Sha256 }> = {
  init: () => ({}),
  on: {
    "config.recorded": (state, { data }) => { state.config = data.hash; },
    "policy.recorded": (state, { data }) => { state.policy = data.hash; },
  },
};

/** The one spelling that locks, the socket and the rules of the sandbox use. Bun asks the system, which knows letter case and links. */
function realpath(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") throw new StartError("ledger_missing", "There is no such folder.");
    throw error;
  }
}

function read<T>(path: string, file: string, parse: (raw: unknown) => T): T {
  if (!existsSync(path)) throw new StartError("settings_invalid", `${file} is missing.`, { file, fields: [] });
  const text = readFileSync(path, "utf8");
  try {
    return parse(Bun.TOML.parse(text));
  } catch (error) {
    // The messages of the kernel name the file and the setting, never a value. Those of the TOML parser quote the text and not its place.
    const line = error instanceof SyntaxError ? brokenLine(text) : undefined;
    const problem = error instanceof SettingsError || error instanceof SchemaError ? error.message : line && `${file}: the statement that begins on line ${line} is not TOML`;
    throw new StartError("settings_invalid", `${file} is not valid.`, { file, fields: problem ? [{ path: file, problem }] : [] });
  }
}

/** Settings are short. In a larger file nobody searches for the mistake. */
const SEARCHED_BYTES = 20_000_000;

/** Everything before this line can be read, and no longer beginning of the text. */
function brokenLine(text: string): number | undefined {
  const lines = text.split("\n");
  for (let [count, left] = [lines.length, SEARCHED_BYTES]; left > 0; count--) {
    const beginning = lines.slice(0, count).join("\n");
    left -= beginning.length + 1;
    try {
      Bun.TOML.parse(beginning);
      return count + 1;
    } catch {
      // The mistake is in it.
    }
  }
  return undefined;
}
