// SPDX-License-Identifier: AGPL-3.0-only

// policy.toml as it is on the drive now. It is read when a gate starts, when somebody signs and when a client asks, and
// never believed half: what an editor has cut off often parses, and the kernel would fill in the rest without a word.

import { readFileSync } from "node:fs";
import { hashJson } from "@keraia/kernel/core";
import { SettingsError, parsePolicy, projectPaths } from "@keraia/kernel/project";
import { type Policy, SchemaError, type Sha256 } from "@keraia/schema";
import type { Clock } from "../ports.ts";
import type { Present } from "./changes.ts";

const NAME = "policy.toml";

export interface PolicyProblem { readonly path: string; readonly problem: string }
export type PolicyFile =
  | { readonly policy: Policy; readonly hash: Sha256; /** Keys that the file does not have, so that the value is one of the kernel. */ readonly filledIn: readonly string[] }
  | { readonly problem: PolicyProblem };

export function readPolicyFile(root: string): PolicyFile {
  let text: string;
  try {
    text = readFileSync(projectPaths(root).policy, "utf8");
  } catch {
    return refused("cannot be read");
  }
  return policyIn(text);
}

export function policyIn(text: string): PolicyFile {
  if (!text.endsWith("\n")) return refused("does not end with a line feed, so a part of it may be missing");
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch {
    return refused("is not TOML");
  }
  try {
    const policy = parsePolicy(raw);
    // The kernel would raise the first of them, and the second turns the rule off that it belongs to.
    if (policy.human.sample_size < 1) return refused("must be at least 1", "human.sample_size");
    if (/^0(\.0*)?$/.test(policy.probes.min_catch_rate)) return refused("must be greater than 0", "probes.min_catch_rate");
    return { policy, hash: hashJson(policy), filledIn: missingIn(policy, raw as object) };
  } catch (error) {
    // The messages of the kernel name the file and the setting, never a value.
    if (error instanceof SettingsError || error instanceof SchemaError) return refused(error.message);
    throw error;
  }
}

const refused = (problem: string, path = NAME): PolicyFile => ({ problem: { path, problem } });

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every value of the policy that the file says nothing about, by its full name. */
function missingIn(policy: object, raw: object, prefix = ""): string[] {
  return Object.entries(policy).flatMap(([key, value]: [string, unknown]) => {
    const given = Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;
    if (isTable(value)) return missingIn(value, isTable(given) ? given : {}, `${prefix}${key}.`);
    return given === undefined ? [`${prefix}${key}`] : [];
  });
}

/** The keys in which two policies differ. */
export function differing(one: object, other: object, prefix = ""): string[] {
  return Object.entries(one).flatMap(([key, value]: [string, unknown]) => {
    const against = (other as Record<string, unknown>)[key];
    if (isTable(value) && isTable(against)) return differing(value, against, `${prefix}${key}.`);
    return hashJson(value) === hashJson(against ?? null) ? [] : [`${prefix}${key}`];
  });
}

/** What a release has to be compared with besides the ledger. Ask each time: both change by themselves. */
export function presentOf(root: string, clock: Pick<Clock, "now">): Present {
  const file = readPolicyFile(root);
  return { now: clock.now(), policy: "hash" in file ? file.hash : undefined };
}
