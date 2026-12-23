// SPDX-License-Identifier: AGPL-3.0-only

import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The project or a configured folder is laid out in a way that would open more than it says. */
export class LayoutError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`${path}: ${problem}`);
    this.name = "LayoutError";
    this.path = path;
  }
}

const FIRMLINK = "/System/Volumes/Data";

/**
 * The one spelling of an existing path that sandbox rules match: no links, and on macOS without the
 * prefix of the data volume. A rule with any other spelling matches nothing.
 */
export function canonical(path: string): string {
  if (!isAbsolute(path) || /[\u0000-\u001f\u007f]/.test(path)) throw new LayoutError(JSON.stringify(path), "not an absolute path without control characters");
  const real = realpathSync.native(path);
  if (!real.startsWith(`${FIRMLINK}/`)) return real;
  const short = real.slice(FIRMLINK.length);
  const [a, b] = [statSync(real), statSync(short)];
  if (a.dev !== b.dev || a.ino !== b.ino) throw new LayoutError(path, "has no canonical spelling");
  return short;
}

/** A folder of the project that must be a folder, not a link: a rule for it would open whatever the link names. */
export function projectFolder(project: string, ...names: string[]): string {
  let path = canonical(project);
  for (const name of names) {
    path = join(path, name);
    if (!lstatSync(path).isDirectory()) throw new LayoutError(path, "is not a folder");
  }
  if (canonical(path) !== path) throw new LayoutError(path, "is a link");
  return path;
}

export const contains = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(outer.endsWith("/") ? outer : `${outer}/`);

/** The links that have to be followed to reach a path, each with what it names. */
export function linksOn(path: string): [link: string, target: string][] {
  const found: [string, string][] = [];
  let [done, rest] = ["/", path.split("/")];
  while (rest.length > 0 && found.length < 40) {
    const name = rest.shift()!;
    if (name === "" || name === ".") continue;
    const next = join(done, name);
    if (name === ".." || !lstatSync(next).isSymbolicLink()) {
      done = next;
      continue;
    }
    const target = readlinkSync(next);
    found.push([next, target]);
    if (isAbsolute(target)) done = "/";
    rest = [...target.split("/"), ...rest];
  }
  return found;
}
