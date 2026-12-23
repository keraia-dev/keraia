// SPDX-License-Identifier: AGPL-3.0-only

import type { Log, ReadOnlyReason, Recovery } from "@keraia/host";
import type { Policy, ProjectConfig, Role } from "@keraia/schema";
import type { Cursor } from "../contract/index.ts";
import type { Identity } from "./human.ts";
import type { History, Writer } from "./ledger.ts";
import type { Life } from "./life.ts";

/**
 * A part of the ledger that a person has accepted although nobody at this machine wrote it (README 3.4). What a person did
 * in an event up to `until` is shown with `received: true`, and a message from there that no request contained is never
 * delivered.
 */
export interface Received {
  readonly origin: "elsewhere" | "rewritten";
  readonly until: Cursor;
}

/** What a person has agreed to on the command line of this start. */
export interface Consent {
  /** Hash of the settings that were shown. */
  readonly trust?: string;
  /** The last event of the ledger that was shown. */
  readonly acceptLedger?: string;
}

/** A project folder and its settings, before anything was written. */
export interface Site {
  /** Canonical. The only spelling of the path that anything in this process uses. */
  readonly root: string;
  /**
   * The settings in force. SETTINGS replaces `config` and `named` together while the server runs, each time by another
   * object, so read them when you need them and keep no copy. Whoever has to know whether they are still those of before
   * compares the object.
   */
  readonly config: ProjectConfig;
  /** Roles that keraia.toml mentions. For all others `config` says `none`, too, and nobody has decided that (SETTINGS-10). */
  readonly named: readonly Role[];
  readonly policy: Policy;
  readonly received?: Received;
}

/** Who this process is. New for every start. */
export interface About {
  readonly instance: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly version: string;
}

/** An open port. */
export interface TcpAccess {
  readonly port: number;
  /** What each request on the port presents as `Authorization: Bearer <token>`. New for every start. It goes into the token file and nowhere else. */
  readonly token: string;
}

/** The runtime folder, private to the user and claimed with the lock held. */
export interface Room {
  /** Where the socket will be. Nothing is there now. */
  readonly socket: string;
  /** Where it has to be bound: `publish` gives it its real name, so a listener that closes later removes nobody's socket. */
  readonly bind: string;
  /** Puts the socket and `server.json` into place, after the socket is bound; with a port also the file `token`, mode 0600, before it (README 3.2). */
  publish(about: About, tcp?: TcpAccess): void;
  /** Removes all of it, as far as it is still what `publish` has put there. */
  clear(): void;
}

/**
 * START. The steps of a start that look at the project folder; app.ts calls them in the order of catalogue section 6.1.
 * Each throws a `StartError` to end the start. Until `room` nothing in the folder has been changed.
 */
export interface Start {
  /** Step 1. Environment and umask of this process. */
  harden(): void;
  /** Steps 2 and 3: which folder, is its layout safe, may its settings and its ledger be used here. */
  inspect(folder: string): Site;
  /** Asked once. */
  identity(site: Site): Identity;
  /** Step 5. */
  room(site: Site): Room;
  /** 32 random bytes that key the fingerprints of commands. They stay with the project; made at the first start. */
  secret(site: Site): Uint8Array;
  /** Step 7, first of all: records the settings if they differ from the last recorded ones. */
  settings(site: Site): Recovery;
  /** Remembers on this machine that a person has allowed what these settings reach, so that the next start does not ask. For `Changeover`. */
  allow(site: Pick<Site, "root" | "config">): void;
  /**
   * The end of step 7: removes the leftovers of a crash. From here on the last position of the ledger is kept outside the
   * project, and clients are warned about a place that is not private or not only here. What it returns keeps the end of
   * a stop in good order: called right before the lock is given back, because whatever is recorded after it seems to be
   * the work of a stranger at the next start.
   */
  attend(site: Site, server: { readonly history: Pick<History, "head" | "bytes">; readonly writer: Pick<Writer, "onFailure">; look(): unknown; readonly life: Pick<Life, "warn" | "onWatch">; readonly log: Log }): () => void;
  /** Why a later step failed, as a `StartError` if a person can do something about it. Otherwise the same error. `lost` is what the writer has found out. */
  explain(error: unknown, site: Site, lost?: ReadOnlyReason): unknown;
}
