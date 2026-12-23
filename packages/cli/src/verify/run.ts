// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { NetOptions } from "@keraia/kernel/net";
import { type CheckedFile, type VerifyOptions, verifyBundle, verifyText } from "@keraia/audit/verify";
import { BIBLIOGRAPHY_PARSER, bibliographyRecord, readBibliography } from "@keraia/sources";
import { type Options, USAGE, UsageError, parseArguments } from "./arguments.ts";
import { extractor, registries } from "./outside.ts";

/** The program around the command. Tests replace the network; no option and no variable does. */
export interface Environment {
  folder: string;
  variables: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  out: (text: string) => Promise<void>;
  err: (text: string) => void;
  isTerminal?: boolean;
  net?: Partial<NetOptions>;
}

/** Codes 0 to 3 are answers of the verifier. */
const DID_NOT_RUN = 4;
const MAX_INPUT = 50_000_000;
const PYTHON = join(import.meta.dirname, "../../../../py/.venv/bin/python");

/** Returns the exit code, except when it was interrupted: that is for the caller, who knows the signal. */
export async function verify(args: readonly string[], env: Environment): Promise<number | "interrupted"> {
  try {
    const options = parseArguments(args);
    if (options === "help") {
      await env.out(USAGE);
      return 0;
    }
    return await run(options, env);
  } catch (error) {
    if (env.signal.aborted) return "interrupted";
    env.err(`keraia-kernel verify: ${(error as Error).message}\n${error instanceof UsageError ? "Call it with --help for the options.\n" : ""}`);
    return DID_NOT_RUN;
  }
}

async function run({ bundle, json, online, input, copies }: Options, env: Environment): Promise<number> {
  const { folder, signal } = env;
  const file = input === undefined ? undefined : checkedFile(resolve(folder, input));
  const files = copies.flatMap((path) => filesAt(resolve(folder, path)));
  const progress = progressOf(env);
  // Without these two nothing is written at all, not even somewhere else.
  const own = online || files.length > 0 ? realpathSync(mkdtempSync(join(tmpdir(), "keraia-verify-"))) : undefined;
  let python: Awaited<ReturnType<typeof extractor>>;
  try {
    if (files.length > 0) {
      python = await extractor(own!, env.variables["KERAIA_PYTHON"] ?? PYTHON);
      if (!python) env.err("There is no Python with keraia-workers here, so a PDF or a page counts only as the file it is, and not for its text.\n");
    }
    const options: VerifyOptions = {
      signal, onProgress: progress.show, ...(file && { input: file }), ...(online && { online: registries(own!, env.variables, signal, env.net) }), ...(files.length > 0 && { copies: { files, ...(python && { extractor: python }) } }),
    };
    const answer = await verifyBundle(resolve(folder, bundle), options).finally(progress.end);
    await env.out(json ? `${JSON.stringify(answer, null, 2)}\n` : verifyText(answer));
    return answer.exit;
  } finally {
    await python?.close();
    if (own !== undefined) rmSync(own, { recursive: true, force: true });
  }
}

/** A `.tex` file names its bibliographies, and they lie next to it. */
function checkedFile(path: string): CheckedFile {
  const here = dirname(path);
  return {
    path: basename(path), content: readRegularFile(path),
    open: (name) => { try { return readRegularFile(resolve(here, name)); } catch { return undefined; } },
    bibliography: { parser: BIBLIOGRAPHY_PARSER, read: (file, open) => bibliographyRecord(readBibliography(file, open)) },
  };
}

function readRegularFile(path: string): Uint8Array {
  const found = statSync(path, { throwIfNoEntry: false });
  if (!found) throw new UsageError(`${path}: there is no such file`);
  if (!found.isFile() || found.size > MAX_INPUT) throw new UsageError(`${path} ${found.isFile() ? `has more than ${MAX_INPUT / 1_000_000} MB` : "is not a file"}`);
  return readFileSync(path);
}

function filesAt(path: string): string[] {
  const found = statSync(path, { throwIfNoEntry: false });
  if (!found) throw new UsageError(`${path}: there is no such file or folder`);
  return found.isDirectory() ? readdirSync(path, { withFileTypes: true }).filter((item) => item.isFile()).map(({ name }) => join(path, name)).sort() : [path];
}

/** One line that is written over, and only where a person is looking at it. */
function progressOf({ isTerminal, err }: Environment): { show: NonNullable<VerifyOptions["onProgress"]>; end: () => void } {
  let shown = "";
  return {
    show: (step, done, total) => {
      const line = `\r${step} ${total === 0 ? 100 : Math.floor((100 * done) / total)}%\u001b[K`;
      if (isTerminal && line !== shown) err(shown = line);
    },
    end: () => { if (shown) err("\r\u001b[K"); },
  };
}
