// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { Transport } from "@keraia/kernel/net";
import { CheckBibReport, assertValid } from "@keraia/schema";
import { readCases } from "../../../sources/test/support/corpus.ts";
import type { Reply } from "../../../sources/test/support/net.ts";
import { questionAt, readRecorded, replay } from "../../../sources/test/support/replay.ts";
import type { Bundling } from "../../src/check-bib/bundle.ts";
import { type Environment, checkBib } from "../../src/check-bib/run.ts";

const CORPUS = join(import.meta.dirname, "../../../sources/test/corpus");
export const CASES = readCases(join(CORPUS, "cases.jsonl"));
export const RECORDED = readRecorded(join(CORPUS, "responses.jsonl"));
export const START = Date.UTC(2026, 11, 23, 10, 0, 0);
export const DAY = 86_400_000;

/** The entries of the development set with these IDs, one below the other. */
export const bib = (...ids: string[]): string => ids.map((id) => CASES.find((one) => one.id === id)?.bib ?? assert.fail(id)).join("\n");
export const GENUINE = CASES.filter(({ truth }) => truth === "valid").map(({ id }) => id);

export function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "keraia-check-bib-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function transportOf(answer: (url: string) => Reply, seen: (url: string, headers: Readonly<Record<string, string>>) => void = () => {}): Transport {
  return async ({ url, headers }) => {
    seen(url.href, headers);
    // What is private is no part of the question.
    const { status = 200, type = "application/json", body = "" } = answer(url.href.replace(/&(?:mailto|api_key)=[^&]*/g, ""));
    return { status, headers: { "content-type": type }, body: (async function* () { yield typeof body === "string" ? new TextEncoder().encode(body) : body; })() };
  };
}

export const HOSTS = ["api.crossref.org", "api.datacite.org", "api.openalex.org", "api.dblp.org", "doi.org", "arxiv.org"];
const recorded = replay(RECORDED);
/** The recorded registries, except that the ones at these hosts are down. What was not recorded gets no answer. */
export const without = (...hosts: string[]) => (url: string): Reply => (hosts.some((host) => new URL(url).hostname === host || new URL(url).hostname.endsWith(`.${host}`)) ? { status: 503, type: "text/html", body: "<html>" } : recorded(url));

/** The recorded registries, where nobody is silent: a search or a list that was not recorded finds nothing. */
export function everybody(url: string): Reply {
  const reply = recorded(url);
  return (reply.status ?? 200) >= 400 && reply.status !== 404 && !/\/works\/doi:|\/\/(?:[a-z]+\.)?(?:doi|arxiv)\.org/.test(url) ? knowsNothing(url) : reply;
}

/** Registries that answer every search with an empty list. */
export function knowsNothing(url: string): Reply {
  const empty: Record<string, unknown> = {
    "api.dblp.org": { result: { hits: { "@total": "0" } } }, "api.crossref.org": { status: "ok", "message-type": "work-list", message: { "total-results": 0, items: [] } },
    "api.openalex.org": { meta: { count: 0 }, results: [] }, "api.datacite.org": { data: [], meta: { total: 0 } },
  };
  return { body: JSON.stringify(empty[new URL(url).hostname] ?? assert.fail(url)) };
}

/** What a request asks, DOI by DOI: which of them share a request differs from run to run. */
export function asked(url: string): string[] {
  const question = questionAt(url) ?? assert.fail(url);
  return (question.ask === "dois" || question.ask === "agency" ? question.dois.map((doi) => ({ ...question, dois: [doi] })) : [question]).map((one) => JSON.stringify(Object.entries(one).sort()));
}

export interface Called { code: number | "interrupted"; out: string; err: string; requests: { url: string; headers: Readonly<Record<string, string>> }[] }

/** A folder with a bibliography in it, in which the command can be called again and again. Time passes only when somebody waits. */
export class Desk {
  readonly folder = folder();
  time = START;
  answer: (url: string) => Reply = everybody;
  variables: Record<string, string> = {};
  isTerminal = { out: false, err: false };
  bundling?: Bundling;

  constructor(content = "", name = "refs.bib") { if (content !== "") this.write(name, content); }

  write(name: string, content: string | Uint8Array): void { writeFileSync(join(this.folder, name), content); }
  read(name: string): string { return readFileSync(join(this.folder, name), "utf8"); }

  /** `until` ends the call before the request with this number. */
  async call(args: readonly string[], until = Infinity): Promise<Called> {
    const called: Omit<Called, "code"> = { out: "", err: "", requests: [] };
    const stop = new AbortController();
    const sleep = async (ms: number): Promise<void> => { this.time += ms; };
    const env: Environment = {
      folder: this.folder, variables: { HOME: this.folder, ...this.variables }, isTerminal: this.isTerminal, signal: stop.signal, ...(this.bundling && { bundling: this.bundling }),
      out: (text) => { called.out += text; }, err: (text) => { called.err += text; },
      runtime: { now: () => this.time, random: (size) => crypto.getRandomValues(new Uint8Array(size)), sync: () => {} },
      net: {
        sleep, resolve: async () => ["93.184.215.14"],
        transport: async (request) => {
          if (called.requests.length >= until) {
            stop.abort();
            throw new Error("interrupted");
          }
          return transportOf(this.answer, (url, headers) => { called.requests.push({ url, headers }); })(request);
        },
      },
    };
    return { code: await checkBib(args, env), ...called };
  }

  async report(...args: string[]): Promise<CheckBibReport & { code: Called["code"]; requests: Called["requests"] }> {
    const { code, out, err, requests } = await this.call(["refs.bib", "--json", ...args]);
    assert.notEqual(out, "", err);
    const report: unknown = JSON.parse(out);
    assertValid(CheckBibReport, report, "report");
    return { ...report, code, requests };
  }
}
