// SPDX-License-Identifier: AGPL-3.0-only

import { statfsSync } from "node:fs";
import { mountOf } from "./darwin.ts";

export interface Volume {
  /** Another computer may write there too, and the locks and syncs of such volumes prove nothing. */
  readonly shared: boolean;
  /** Whether its files belong to somebody. Otherwise modes keep nobody out. Volumes without sockets, exFAT and FAT, have no owners either. */
  readonly owners: boolean;
}

/** `f_type` on Linux: NFS, SMB, CIFS, SMB2, 9P, AFS, Ceph; exFAT, FAT. */
const SHARED = new Set([0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x01021997, 0x5346414f, 0x00c36400]);
const FAT = new Set([0x2011bab0, 0x4d44]);

/** What the system says about the volume of an existing path. */
export function volumeOf(path: string): Volume {
  if (process.platform === "darwin") return fromMount(mountOf(path));
  const type = statfsSync(path).type >>> 0;
  return { shared: SHARED.has(type), owners: !FAT.has(type) };
}

/** The system attaches FAT volumes without owners. Whoever mounts one by hand can say otherwise, and has no owners all the same. */
export const fromMount = ({ type, owners, local }: ReturnType<typeof mountOf>): Volume => ({ shared: !local, owners: owners && type !== "exfat" && type !== "msdos" });

export function freeBytes(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
}

/** Services that copy a folder between computers. Whether the system does that with `~/Documents` cannot be seen from here. */
const SYNCED = /\/Library\/(Mobile Documents|CloudStorage)\/|\/(Dropbox|OneDrive|Google Drive|iCloud Drive)( \([^/]+\)| - [^/]+)?\//i;
export const isSynced = (root: string): boolean => SYNCED.test(`${root}/`);
/** What they make of a ledger that two computers have written: `events (conflicted copy).jsonl`, `events 2.jsonl`. */
export const isConflictedCopy = (name: string): boolean => /^events.+\.jsonl$/i.test(name) || /^head.*conflict/i.test(name);
