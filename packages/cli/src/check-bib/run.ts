// SPDX-License-Identifier: AGPL-3.0-only

import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Runtime, systemRuntime } from "@keraia/kernel/core";
import { type NetOptions, createNet } from "@keraia/kernel/net";
import { projectPaths } from "@keraia/kernel/project";
import { type Answer, Answers, deriveEntry, entryChecks } from "@keraia/kernel/registry";
import type { CheckBibReport } from "@keraia/schema";
import { type BibliographyReport, type ParsedBibliography, type ParsedEntry, RegistryClient, checkBibliography, readBibliography, recordCheck } from "@keraia/sources";
import { type Options, USAGE, UsageError, parseArguments } from "./arguments.ts";
import { BUNDLING, type Bundling, bundleCheck } from "./bundle.ts";
import { AnswerCache } from "./cache.ts";
import { annotationsOf, markdownOf, outputsOf } from "./github.ts";
import { exitCodeOf, reportOf } from "./report.ts";
import { sarifOf } from "./sarif.ts";
import { printText } from "./text.ts";

/** The program around the command. Tests replace the network and the clock; no option and no variable does. */
export interface Environment {
  /** The folder the command was called from. */
  folder: string;
  variables: Readonly<Record<string, string | undefined>>;
  out: (text: string) => unknown;
  err: (text: string) => unknown;
  /** Whether a person watches the two streams. */
  isTerminal: { out: boolean; err: boolean };
  signal: AbortSignal;
  runtime?: Runtime;
  net?: Pick<NetOptions, "transport" | "resolve" | "sleep">;
  /** In place of the exporter and the verifier. */
  bundling?: Bundling;
}

const DAY = 86_400_000;
/** Longer than any bibliography, shorter than what fills the memory. */
const MAX_FILE = 20_000_000;
const DID_NOT_RUN = 4;
/** `\\nocite{*}`, and parts that cannot be found by their name: `\\input{\\folder/a}`, `\\input a`, `\\import{…}{…}`. Then any entry may be cited. */
const CITES_UNSEEN = /\\nocite\s*\{\s*\*\s*\}|\\(?:input|include|subfile)(?:\s*\{[^{}]*[\\#]|\s+[^\s{])|\\(?:sub)?(?:import|includefrom|inputfrom)(?![A-Za-z])/;

class Interrupted extends Error {}

/** Returns the exit code, except when it was interrupted: that is for the caller, who knows the signal. */
export async function checkBib(args: readonly string[], env: Environment): Promise<number | "interrupted"> {
  let options: Options | "help";
  try {
    options = parseArguments(args);
    if (options === "help") {
      await env.out(USAGE);
      return 0;
    }
    return await run(options, env);
  } catch (error) {
    if (error instanceof Interrupted || env.signal.aborted) {
      env.err("\nInterrupted. The answers so far are stored; the same command goes on from here.\n");
      return "interrupted";
    }
    env.err(`keraia-kernel check-bib: ${(error as Error).message}\n${error instanceof UsageError ? "Call it with --help for the options.\n" : ""}`);
    return DID_NOT_RUN;
  }
}

async function run(options: Options, env: Environment): Promise<number> {
  const runtime = env.runtime ?? systemRuntime;
  const { bibliography, isPrinted, files, place } = readInput(options.file, env.folder);
  const printed: ParsedBibliography = { ...bibliography, entries: bibliography.entries.filter(isPrinted) };
  // Before anything is asked: an answer nobody can write down would have been fetched in vain.
  const [bundle, sarif] = [options.bundle, options.sarif].map((path) => (path === undefined ? undefined : outputPath(resolve(env.folder, path), files)));
  if (bundle !== undefined && existsSync(bundle)) throw new UsageError(`${options.bundle} exists already, and a bundle never replaces a file; choose another name`);
  const kept = options.ledger === undefined ? undefined : resolve(env.folder, options.ledger);
  if (kept !== undefined && existsSync(projectPaths(kept).internal)) throw new UsageError(`${options.ledger} holds a ledger already; name a new folder`);

  const cache = await AnswerCache.open(cacheFolder(options, env), { offline: options.offline, wait: waiting(env) });
  let temporary: string | undefined;
  try {
    const result = await ask(printed, cache, options, env, runtime);
    const uncited = [...new Set(bibliography.entries.filter((entry) => !isPrinted(entry)).map(({ key }) => key))];
    const report: CheckBibReport = reportOf({ path: options.file, bibliography, uncited, result, now: runtime.now(), offline: options.offline, place });
    // The record is about the whole file, so that anybody who has the file can compare them. Nobody was asked about the entries that are not printed, and that is what their checks say.
    const nobody = new Answers();
    const checked = result.entries[Symbol.iterator]();
    const checks = bibliography.entries.map((entry) => (isPrinted(entry) ? checked.next().value!.checks : entryChecks(deriveEntry(entry.csl, nobody))));
    const record = projectPaths(kept ?? (temporary = mkdtempSync(join(tmpdir(), "keraia-check-bib-"))));
    const events = recordCheck(record, { path: options.file, bibliography, checks, answers: cache.blobs, runtime });
    if (bundle !== undefined) report.bundle = { path: options.bundle!, ...await bundleCheck(env.bundling ?? BUNDLING, record, events.at(-1)!, bundle, env.signal) };
    if (sarif !== undefined) writeWhole(sarif, `${JSON.stringify(sarifOf(report), null, 2)}\n`);
    await env.out(options.json ? `${JSON.stringify(report, null, 2)}\n` : printText(report, env.isTerminal.out && !env.variables["NO_COLOR"]));
    if (options.github) {
      await env.out(annotationsOf(report).map((line) => `${line}\n`).join(""));
      const { GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs } = env.variables;
      if (summary) appendFileSync(summary, `${markdownOf(report)}\n`);
      if (outputs) appendFileSync(outputs, outputsOf(report));
    }
    return exitCodeOf(report, options.failOn);
  } finally {
    cache.close();
    if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true });
  }
}

/**
 * Asks for whatever the stored answers leave open. An entry that fails only because of answers from an earlier day is
 * asked about again: a work may have been registered since, and nobody should be accused on yesterday's word.
 */
async function ask(bibliography: ParsedBibliography, cache: AnswerCache, { offline, maxAgeDays }: Options, env: Environment, runtime: Runtime): Promise<BibliographyReport> {
  const { KERAIA_CONTACT_EMAIL: contact, OPENALEX_API_KEY: openalexKey } = env.variables;
  const net = createNet({ blobs: cache.blobs, cacheDir: cache.http, offline, now: runtime.now, ...env.net });
  const check = async (known: readonly Answer[]) => {
    // `fresh`: the cache has been read already, with an age limit for all questions alike.
    const client = new RegistryClient({ net, fresh: true, signal: env.signal, now: runtime.now, contact, openalexKey, ...(offline ? { sleep: async () => {} } : env.net?.sleep && { sleep: env.net.sleep }) });
    for (const answer of known) client.answers.add(answer);
    const line = progress(env, runtime);
    return untilInterrupted(checkBibliography(bibliography, client, line.show), env.signal).finally(line.end);
  };

  if (!offline) cache.prune(runtime.now() - maxAgeDays * DAY);
  const result = await check(cache.read());
  if (offline) return result;
  const since = new Date(runtime.now() - DAY).toISOString();
  const doubtful = new Set(result.entries.flatMap(({ verdict, checks }) => (verdict === "fail" ? checks : [])).filter(({ verdict, code }) => verdict === "fail" && code !== "D-VERSION")
    .flatMap(({ responses }) => responses ?? []).filter((response) => response.fetch.at < since).map((response) => response.fetch.url));
  return doubtful.size === 0 ? result : check(cache.read().filter(({ response }) => !(doubtful.has(response.fetch.url) && response.fetch.at < since)));
}

interface Input {
  bibliography: ParsedBibliography;
  /** Whether the paper prints this entry. Only then it is looked up: a `.bib` may serve many papers. */
  isPrinted: (entry: ParsedEntry) => boolean;
  /** Everything that was read. */
  files: string[];
  place: (name: string) => string;
}

function readInput(file: string, folder: string): Input {
  const path = resolve(folder, file);
  const here = dirname(path);
  const files = [path];
  const content = readRegularFile(path);
  let citesUnseen = CITES_UNSEEN.test(Buffer.from(content).toString("latin1"));
  const bibliography = readBibliography({ path: basename(path), content }, (name) => {
    try {
      const part = resolve(here, name);
      const bytes = readRegularFile(part);
      files.push(part);
      citesUnseen ||= CITES_UNSEEN.test(Buffer.from(bytes).toString("latin1"));
      return bytes;
    } catch {
      // It becomes a `missing_file` of the report.
      return undefined;
    }
  });
  const place = (name: string): string => {
    const shown = relative(folder, resolve(here, name));
    return shown.startsWith("..") && isAbsolute(file) ? resolve(here, name) : shown;
  };
  const keys = bibliography.citations?.map(({ key }) => key) ?? [];
  const cited = citesUnseen || keys.length === 0 ? undefined : new Set(keys);
  return { bibliography, isPrinted: ({ key, file: name }) => !cited || cited.has(key) || !/\.bib$/i.test(name), files, place };
}

/** A `.tex` file may name anything, also a device or a pipe that never ends. */
function readRegularFile(path: string): Uint8Array {
  const found = statSync(path, { throwIfNoEntry: false });
  if (!found) throw new UsageError(`${path}: there is no such file`);
  if (!found.isFile()) throw new UsageError(`${path} is not a file`);
  if (found.size > MAX_FILE) throw new UsageError(`${path} has more than ${MAX_FILE / 1_000_000} MB`);
  return readFileSync(path);
}

function outputPath(path: string, inputs: readonly string[]): string {
  if (!statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`there is no folder ${dirname(path)}`);
  const real = (one: string) => (existsSync(one) ? realpathSync(one) : one);
  if (inputs.some((input) => real(input) === real(path))) throw new UsageError(`${path} is a file of the bibliography and would be overwritten`);
  return path;
}

/** The old file or the whole new one: a reader in between, or a crash, never meets half of it. */
function writeWhole(path: string, content: string | Uint8Array): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, content);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function cacheFolder({ cache }: Options, { folder, variables }: Environment): string {
  if (cache !== undefined) return resolve(folder, cache);
  const base = variables["XDG_CACHE_HOME"];
  return join(base && isAbsolute(base) ? base : join(variables["HOME"] || homedir(), ".cache"), "keraia", "check-bib");
}

function waiting({ err, signal }: Environment): (ms: number) => Promise<void> {
  let isTold = false;
  return async (ms) => {
    if (!isTold) err("Another check is running. Waiting for it, so that the registries are asked at the pace they allow.\n");
    isTold = true;
    await untilInterrupted(new Promise((done) => { setTimeout(done, ms); }), signal);
  };
}

/** A line that is rewritten for a person who watches, and now and then a new one for a log. */
function progress({ err, isTerminal }: Environment, runtime: Runtime): { show: (done: number, total: number) => void; end: () => void } {
  let [shown, at] = [-1, runtime.now()];
  return {
    show(done, total) {
      if (done === shown || total === 0 || (!isTerminal.err && runtime.now() - at < 15_000)) return;
      [shown, at] = [done, runtime.now()];
      err(`${isTerminal.err ? "\r" : ""}${done} of ${total} references looked up${isTerminal.err ? "" : "\n"}`);
    },
    end() { if (isTerminal.err && shown >= 0) err("\n"); },
  };
}

function untilInterrupted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((done, failed) => {
    const stop = () => failed(new Interrupted());
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(done, failed).finally(() => signal.removeEventListener("abort", stop));
  });
}
