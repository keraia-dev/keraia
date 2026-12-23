// SPDX-License-Identifier: AGPL-3.0-only

// keraia.toml as it is now, and its replacement. The file belongs to the person: it can change, vanish or be nonsense at
// any moment, and none of that may reach the settings in force without a preview.

import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discard, jcs, sha256, syncDirectory } from "@keraia/kernel/core";
import { SettingsError, parseConfig, projectPaths } from "@keraia/kernel/project";
import { configProblem } from "@keraia/providers";
import { type ProjectConfig, SchemaError, type Sha256 } from "@keraia/schema";
import { refuse } from "../codes.ts";
import { type InForce, ROLES, type Steps, namedFor, namedRoles } from "../ports/index.ts";
import { looksLikeKey, problemsIn } from "./keys.ts";
import { type Edit, brokenAt, edited, literal, placeOf } from "./toml.ts";

export interface Field { readonly path: string; readonly problem: string }

/** What stands in the file. `revision` is there whenever its bytes could be read. */
export type Found =
  | { readonly state: "unreadable"; readonly fields: readonly Field[] }
  | { readonly state: "invalid"; readonly revision: Sha256; readonly fields: readonly Field[] }
  | Good;
export interface Good extends InForce {
  readonly state: "valid";
  readonly revision: Sha256;
  readonly text: string;
}

const NAME = "keraia.toml";
/** Far more than anybody writes, and little enough to be read whenever a client asks. */
const MAX_BYTES = 1024 * 1024;

const unreadable = (problem: string): Found => ({ state: "unreadable", fields: [{ path: NAME, problem }] });

/** The bytes of a regular file with one name, or why not. A link or a second name would lead a change somewhere else (START-16). */
function bytesOf(path: string): { bytes: Buffer; mode: number; uid: number; gid: number } | Found {
  let fd: number;
  try {
    // A pipe in its place must not hold up the server.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return unreadable(code === "ENOENT" ? "is missing" : code === "ELOOP" || code === "EMLINK" ? "is a link" : "cannot be read");
  }
  try {
    const { mode, uid, gid, size, nlink, isFile } = shapeOf(fd);
    if (!isFile) return unreadable("is no regular file");
    if (nlink > 1) return unreadable("has a second name");
    if (size > MAX_BYTES) return unreadable(`has more than ${MAX_BYTES} bytes`);
    return { bytes: readFileSync(fd), mode, uid, gid };
  } catch {
    return unreadable("cannot be read");
  } finally {
    closeSync(fd);
  }
}

function shapeOf(fd: number) {
  const stat = fstatSync(fd);
  return { mode: stat.mode & 0o7777, uid: stat.uid, gid: stat.gid, size: stat.size, nlink: stat.nlink, isFile: stat.isFile() };
}

export function readSettings(root: string): Found {
  const found = bytesOf(projectPaths(root).config);
  return "state" in found ? found : understood(found.bytes);
}

const isToml = (text: string): boolean => {
  try {
    Bun.TOML.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** Messages say what is wrong and where, and never what stands there: it may be a key. */
function understood(bytes: Buffer): Found {
  const revision = sha256(bytes);
  const invalid = (...fields: Field[]): Found => ({ state: "invalid", revision, fields });
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return invalid({ path: NAME, problem: "is not text in UTF-8" });
  }
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch {
    const at = brokenAt(text, isToml);
    return invalid({ path: at === undefined ? NAME : placeOf(text, at), problem: "is not TOML" });
  }
  let config: ProjectConfig;
  try {
    config = parseConfig(raw);
  } catch (error) {
    if (error instanceof SchemaError) return invalid({ path: error.path.split("/").slice(1).map((name) => (looksLikeKey(name) ? "…" : name)).join(".") || NAME, problem: "is not a setting that Keraia knows, or has a value of the wrong kind" });
    if (error instanceof SettingsError) return invalid(contradiction(raw as Raw));
    throw error;
  }
  const problems = [...problemsIn(config.models), ...unknownServices(config)];
  return problems.length > 0 ? invalid(...problems) : { state: "valid", revision, text, config, named: namedRoles(raw) };
}

interface Raw { roles?: Record<string, string>; models?: Record<string, { base_url?: string }> }

/** Which of the two contradictions `parseConfig` has found. Its own message repeats the value. */
function contradiction({ roles = {}, models = {} }: Raw): Field {
  const isKnown = (role: string, name: string) => name === "none" || (name === "minicheck" && (role === "checker" || role === "auditor")) || Object.hasOwn(models, name);
  const role = Object.entries(roles).find(([key, name]) => !isKnown(key, name))?.[0];
  if (role !== undefined) return { path: `roles.${role}`, problem: "names no entry of [models]" };
  const entry = Object.entries(models).find(([, { base_url }]) => base_url !== undefined && !URL.canParse(base_url))?.[0];
  return { path: entry === undefined ? NAME : `models.${entry}.base_url`, problem: "is not valid" };
}

/** An entry that names a service has to fit to it, or its key would go somewhere else. */
const unknownServices = ({ models }: ProjectConfig): Field[] => Object.entries(models).flatMap(([name, model]) => {
  const problem = configProblem(model);
  // What a person still has to add is a problem of the choice and not of the file.
  return !problem || (problem.setting === "base_url" && model.base_url === undefined) ? [] : [{ path: `models.${name}.${problem.setting}`, problem: SERVICE_PROBLEMS[problem.setting] }];
});
const SERVICE_PROBLEMS = {
  service: "is not in the catalogue", provider: "is no protocol of this service", base_url: "is not an address of this service", alias: "is only for a service whose customers name their models themselves",
};

// ---- comparison

/** The lines about models and roles, by name, with their values as TOML. An entry of `[models]` has one line for each key. */
export function linesOf({ config, named }: InForce): Map<string, string> {
  const lines = new Map<string, string>();
  for (const [name, entry] of Object.entries(config.models)) for (const [key, value] of Object.entries(entry)) if (value !== undefined) lines.set(`models.${name}.${key}`, literal(value));
  // `none` that nobody has written is no line (SETTINGS-10).
  for (const role of ROLES) if (named.includes(role) || namedFor(config, role) !== "none") lines.set(`roles.${role}`, literal(namedFor(config, role)));
  return lines;
}
/** Everything that only a start puts in force. */
function otherLines({ models: _, roles: __, ...others }: ProjectConfig): Map<string, string> {
  const lines = new Map<string, string>();
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) for (const [key, inner] of Object.entries(value)) walk(inner, path === "" ? key : `${path}.${key}`);
    else lines.set(path, literal(value));
  };
  walk(others, "");
  return lines;
}
export const differing = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name));
export const needsRestart = (inForce: InForce, file: InForce): string[] => differing(otherLines(inForce.config), otherLines(file.config));

// ---- change

/** The text with the edit, checked: it means what the file has meant, with the edit and nothing else (SETTINGS-04). `undefined`: a person has to do it. */
export function rewritten({ text }: Good, edit: Edit): string | undefined {
  const result = edited(text, edit);
  if (result === undefined || !isToml(result)) return undefined;
  const before = Bun.TOML.parse(text) as { roles?: object; models?: object };
  const wanted = {
    ...before, ...(Object.keys(edit.roles).length > 0 && { roles: { ...before.roles, ...edit.roles } }), ...(Object.keys(edit.models).length > 0 && { models: { ...before.models, ...edit.models } }),
  };
  return isEqual(Bun.TOML.parse(result), wanted) ? result : undefined;
}
const isEqual = (a: unknown, b: unknown): boolean => {
  try {
    return jcs(a) === jcs(b);
  } catch {
    // Numbers that the ledger does not take. The schema of the settings refuses them as well.
    return false;
  }
};

const failed = (problem: string) => refuse("settings_invalid", { fields: [{ path: NAME, problem }] });

/**
 * Puts another text in the place of the one that `expected` stands for. The new one is on the drive before the last look
 * at the old one, and between that look and the rename there is nothing to wait for. No system offers more: a save in
 * between, which takes microseconds, would be lost.
 *
 * Whatever goes wrong before the rename is a refusal, and the file is as it was. After it an error is an error: the file
 * is the new one, and nobody can say whether it stays after a power cut.
 */
export function replaceSettings(root: string, expected: Sha256, text: string, { sync, steps }: { sync(fd: number): void; steps: Steps }): void {
  const { config: path, internal } = projectPaths(root);
  const before = bytesOf(path);
  if ("state" in before) throw refuse("settings_invalid", { fields: [...(before as Extract<Found, { fields: unknown }>).fields] });
  // In the folder that a start clears of what a crash has left, on the same volume as the file.
  const temporary = join(internal, `.tmp-${randomUUID()}`);
  try {
    write(temporary, text, before, sync);
    steps.pass("settings.written");
    const now = bytesOf(path);
    if ("state" in now) throw refuse("settings_invalid", { fields: [...(now as Extract<Found, { fields: unknown }>).fields] });
    const revision = sha256(now.bytes);
    if (revision !== expected) throw refuse("content_changed", { sha256: revision });
    renameSync(temporary, path);
  } catch (error) {
    discard(temporary);
    // A full disk here is no reason to give up the ledger: that finds out for itself.
    if ((error as NodeJS.ErrnoException).syscall !== undefined) throw failed("cannot be written");
    throw error;
  }
  steps.pass("settings.replaced");
  for (const folder of [root, internal]) syncDirectory(folder, sync);
}

function write(path: string, text: string, { mode, uid, gid }: { mode: number; uid: number; gid: number }, sync: (fd: number) => void): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, text);
    const made = fstatSync(fd);
    if (made.uid !== uid || made.gid !== gid) fchownSync(fd, uid, gid);
    fchmodSync(fd, mode);
    sync(fd);
  } finally {
    closeSync(fd);
  }
}
