// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { type State, sessionsState } from "@keraia/host";
import type { EventData, LedgerEvent } from "@keraia/schema";
import { systemRuntime } from "@keraia/kernel/core";
import { initProject, projectPaths } from "@keraia/kernel/project";
import { noteLedger } from "../../src/start/index.ts";

/**
 * What the machine remembers of its projects would lie in the home folder. Tests have a place of their own, and the
 * servers they start as processes share it, also those that import this file.
 */
const STATE = "krs-state-";
if (!process.env["XDG_STATE_HOME"]?.includes(STATE)) {
  const folder = process.env["XDG_STATE_HOME"] = mkdtempSync(join(tmpdir(), STATE));
  process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
}

/**
 * This machine knows the ledger as it is now, and that somebody has it open. For a test that has cut or continued it by
 * itself between two starts. Without that the second one asks a person (START-19).
 */
export function knowLedger(root: string): void {
  try {
    noteLedger(realpathSync.native(root), { sync() {}, open: true });
  } catch {
    // There is no ledger, or its last line is damaged.
  }
}

const started = new Set<string>();

/**
 * `startTestServer` and `startProcess` vouch for a ledger before the first start of a folder, which may be a copy, and
 * never again: from then on only servers write it, and one that asks a person after a crash or a failure is wrong.
 */
export function knowAtFirst(root: string): void {
  if (started.has(root)) return;
  started.add(root);
  knowLedger(root);
}

/** A new project in a folder of its own, removed after the test file. */
export function newProject(): string {
  // Short, because the path of the socket below it may have 103 bytes.
  const root = mkdtempSync(join(tmpdir(), "krs-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  // Not after the time at which the clock of a test begins: health would say that it is behind (WRITER-20).
  initProject(root, { name: "test", runtime: { ...systemRuntime, now: () => Math.min(Date.now(), Date.UTC(2026, 11, 3, 9)) } });
  knowLedger(root);
  return root;
}

/** What a session that begins now is bound to. The writer refuses settings that nobody has recorded (WRITER-15). */
export function settingsIn(state: State): Pick<EventData<"session.started">, "config" | "policy"> {
  const { config, policies } = state.of(sessionsState);
  return { config: config!, policy: [...policies].at(-1)! };
}

/** The lines of the ledger as they are on the disk, read without the kernel. */
export const ledgerOf = (root: string): LedgerEvent[] =>
  readFileSync(join(projectPaths(root).ledger, "events.jsonl"), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as LedgerEvent);
