// SPDX-License-Identifier: AGPL-3.0-only

// Where the socket lies (README 3.2) and that nobody else can get at it. Whoever can connect can sign.

import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { sha256, syncDirectory } from "@keraia/kernel/core";
import { StartError } from "../codes.ts";
import { userTempDir } from "./darwin.ts";

const SOCKET = "server.sock";
/** The socket until it has its name, no longer than that. */
const UNNAMED = /^\.[0-9a-f]{10}$/;

/** Folders of the system that are private to this account. Empty if it has none. */
export function privateFolders(environment: NodeJS.ProcessEnv = process.env): string[] {
  const runtime = environment["XDG_RUNTIME_DIR"];
  if (runtime !== undefined && isAbsolute(runtime)) return [runtime];
  return process.platform === "darwin" ? [userTempDir()] : [];
}

/** The folder for the socket: `run` in the project if the socket can be there and is protected there, or one below a private folder. */
export function socketFolder(root: string, run: string, { fits, inProject, elsewhere }: { fits: (path: string) => boolean; inProject: boolean; elsewhere: readonly string[] }): string {
  const names = [...(inProject ? [run] : []), ...elsewhere.filter(isOursAlone).map((folder) => join(folder, `keraia-${sha256(root).slice(7, 23)}`))];
  const folder = names.find((name) => fits(join(name, SOCKET)));
  if (folder === undefined) throw new StartError("no_socket_location", "No folder can hold the socket: the path of the project is too long or its volume does not protect sockets, and the system names no private folder.");
  return folder;
}

const mine = process.getuid?.();
const isOursAlone = (path: string): boolean => {
  const folder = lstatSync(path, { throwIfNoEntry: false });
  return folder !== undefined && folder.isDirectory() && folder.uid === mine && (folder.mode & 0o077) === 0;
};

/** Makes a folder ours alone, or refuses it as it is. With `owners: false` its volume keeps nobody out, and nothing can be made of that. */
export function claimFolder(path: string, { owners }: { owners: boolean }): void {
  const unsafe = () => new StartError("unsafe_runtime_dir", "The runtime folder is a link, belongs to somebody else, or is open to others.", { path });
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const folder = lstatSync(path);
  if (!folder.isDirectory() || folder.uid !== mine) throw unsafe();
  if ((folder.mode & 0o077) !== 0) chmodSync(path, 0o700);
  if (owners && !isOursAlone(path)) throw unsafe();
}

/** With the lock held, a socket that is still here belongs to a server that died. Anything else is not ours to remove. */
export function clearSocket(folder: string): string {
  const socket = join(folder, SOCKET);
  const left = lstatSync(socket, { throwIfNoEntry: false });
  if (left && !left.isSocket()) throw occupied(socket);
  for (const name of readdirSync(folder)) if (name === SOCKET || UNNAMED.test(name)) rmSync(join(folder, name), { force: true });
  return socket;
}

/** `rename` puts a file over a file or a link, and never follows one. */
export function expectFile(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) throw occupied(path);
}
const occupied = (path: string) => new StartError("socket_path_occupied", "Something else has the name of the socket or of a file that belongs to it.", { path });

/** After the socket was bound: what counts is what the system made of it. */
export function assertPrivate(paths: readonly string[]): void {
  for (const path of paths) {
    const { uid, mode } = lstatSync(path);
    if (uid !== mine || (mode & 0o077) !== 0) throw new StartError("unsafe_runtime_dir", "The socket or a folder above it is open to others.", { path });
  }
}

/** Removes a folder that was only for the socket. */
export function leaveFolder(folder: string): void {
  try {
    rmdirSync(folder);
  } catch {
    // Not empty, or gone.
  }
}

/** Whether two programs cannot both make a file here, and whether a folder can be synced: the lock and the ledger rest on it. */
export function assertLockable(folder: string, sync: (fd: number) => void): void {
  const file = join(folder, ".probe");
  rmSync(file, { force: true });
  let refused = false;
  try {
    writeFileSync(file, "", { flag: "wx" });
    try {
      writeFileSync(file, "", { flag: "wx" });
    } catch (error) {
      refused = (error as NodeJS.ErrnoException).code === "EEXIST";
    }
    syncDirectory(folder, sync);
  } catch (error) {
    // These say something about the space or about this folder, not about the volume.
    if (["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    refused = false;
  } finally {
    rmSync(file, { force: true });
  }
  if (!refused) throw new StartError("unsupported_volume", "The volume of the project cannot hold locks or does not confirm writes.", { path: folder });
}
