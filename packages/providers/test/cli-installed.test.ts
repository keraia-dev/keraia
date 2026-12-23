// SPDX-License-Identifier: AGPL-3.0-only

// The real clients, if they are installed, against a server on this machine: no model is called and
// no login is used. This is the rehearsal every session starts with.

import { test } from "node:test";
import { rehearseClaude } from "../src/cli/claude-cli.ts";
import { describe as describeCodex, rehearseCodex } from "../src/cli/codex-cli.ts";
import { findProgram } from "../src/cli/process.ts";
import type { NativeRequest } from "../src/lower.ts";

const { env } = process;
const never = new AbortController().signal;
/** A rehearsal is of the same kind as the request it is for. */
const request = (withSchema: boolean): NativeRequest => ({ system: "x", messages: [], tools: [], toolChoice: "none", maxOutput: 1_000, ...(withSchema && { output: { name: "x", schema: {} } }) });
const installed = (name: string) => { try { return findProgram(name, env); } catch { return undefined; } };
const claude = installed("claude");
const codex = installed("codex");

/** The client treats models differently: some get its note as a message of its own, some as a part of the prompt. */
const CLAUDE_MODELS = [
  "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5", "claude-mythos-5-2", "claude-mythos-5-1", "claude-mythos-5", "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
  "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6", "claude-haiku-5-5", "claude-haiku-4-5",
];

test("the installed claude sends exactly what it is given", { skip: claude ? false : "claude is not installed", timeout: 120_000 }, async () => {
  for (const model of CLAUDE_MODELS) for (const withSchema of [false, true]) await rehearseClaude({ program: claude!, env, model, confinement: {} }, request(withSchema), never);
  await rehearseClaude({ program: claude!, env, model: "claude-opus-5-6", confinement: {} }, { ...request(false), effort: "max" }, never);
});

test("the installed codex sends exactly what it is given", { skip: codex ? false : "codex is not installed", timeout: 120_000 }, async () => {
  const client = await describeCodex(codex!, env, {}, never);
  for (const withSchema of [false, true]) await rehearseCodex({ program: codex!, env, confinement: {}, login: "/nonexistent", model: "gpt-6.2-sol", ...client }, request(withSchema), never);
  await rehearseCodex({ program: codex!, env, confinement: {}, login: "/nonexistent", model: "gpt-6.2-sol", ...client }, { ...request(false), effort: "max" }, never);
});
