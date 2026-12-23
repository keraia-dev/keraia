// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of SRC share: the real server with the real network of the kernel, whose servers, registries and
// workers exist only here. Time passes while somebody waits for an answer. A crash is a copy of the folder in the moment
// of a commit: that is what SIGKILL leaves.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { type Tool, ToolDenied, ToolFailed } from "@keraia/host";
import { type SourceExtractor, sourcesState } from "@keraia/host/sources";
import { KERNEL_ACTOR, type TextExtractor, hashJson, sha256 } from "@keraia/kernel/core";
import type { Transport } from "@keraia/kernel/net";
import { recordedConfig } from "@keraia/kernel/project";
import type { Question } from "@keraia/kernel/registry";
import { endpointOf } from "@keraia/providers";
import type { EventData, EventType, Extractor, LedgerEvent, NewEvent, ProjectConfig, Ulid } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { FakeRegistries, bodies } from "../../../kernel/test/support/registry.ts";
import { questionAt } from "../../../sources/test/support/replay.ts";
import { createModelCalls } from "../../../host/src/calls/index.ts";
import type { Parts } from "../../src/app.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createServerNet } from "../../src/outside/net.ts";
import type { Limits } from "../../src/limits.ts";
import type { JobResult } from "../../src/contract/index.ts";
import { createJobs } from "../../src/jobs/index.ts";
import type { Core, CreateModule, JobRequest, Models, State } from "../../src/ports/index.ts";
import { createSourcesWith } from "../../src/sources/index.ts";
import type { Scan } from "../../src/sources/scan.ts";
import { assertDerived } from "../support/derived.ts";
import { ledgerOf, newProject, settingsIn } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

export const SESSION = "01KE0000000000000000000001";
export const DOCUMENT = "review";

// ---- the network

export interface Reply { status?: number; type?: string; body?: string | Uint8Array | AsyncIterable<Uint8Array>; location?: string; headers?: Record<string, string> }
export type Site = (url: string) => Reply | Promise<Reply | undefined> | undefined;

export const json = (value: unknown): Reply => ({ body: JSON.stringify(value) });
export const html = (body: string, head = ""): Reply => ({ type: "text/html; charset=utf-8", body: `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>` });
/** The scripted extractor finds this text in it. */
export const pdf = (text: string): Reply => ({ type: "application/pdf", body: `%PDF-1.7\n${text}` });

export interface FakeNet { readonly site: Site; readonly requests: string[]; readonly transport: Transport; count(part: string): number }
/** One server for every name. An address nobody has is a 503, as from a server that is down. */
export function fakeNet(site: Site): FakeNet {
  const requests: string[] = [];
  return {
    site, requests, count: (part) => requests.filter((url) => url.includes(part)).length,
    async transport({ url, signal }) {
      requests.push(url.href);
      const { status = 200, type = "application/json", body = "", location, headers } = await site(url.href) ?? { status: 503, type: "text/html", body: "<html>down</html>" };
      signal.throwIfAborted();
      const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
      return { status: location === undefined ? status : 302, headers: { "content-type": type, ...(location !== undefined && { location }), ...headers }, body: bytes instanceof Uint8Array ? once(bytes) : bytes };
    },
  };
}
async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> { yield bytes; }

/** The registries of a small world, as their servers answer. `site` answers for everything else. */
export function registries(world: FakeRegistries, site: Site = () => undefined): Site {
  return (url) => {
    const question = /[?&]select=id%2Cdoi%2Cids%2Clocations|[?&]select=id,/.test(url) ? undefined : questionAt(url);
    if (!question) return site(url);
    if (question.ask === "search") return searched(world, question);
    const { response } = world.answer(question);
    if (response.fetch.outcome === "undetermined") return { status: 503, type: "text/html", body: "<html>busy</html>" };
    // The network turns away what does not come as the type it asked for.
    const type = response.registry !== "arxiv" ? response.fetch.contentType! : question.ask === "arxiv-history" ? "text/xml" : "application/atom+xml";
    return { status: response.fetch.status, type, body: bodies.get(response.fetch.sha256)! };
  };
}

/** A search finds every work with all its words in the title. */
function searched(world: FakeRegistries, { registry, query }: Extract<Question, { ask: "search" }>): Reply {
  if (world.down.has(registry)) return { status: 429, type: "text/html", body: "<html>slow down</html>" };
  if (registry === "arxiv") return { type: "application/atom+xml", body: "<feed><opensearch:totalResults>0</opensearch:totalResults></feed>" };
  const { response } = world.answer({ ask: "title", registry, words: query.toLowerCase() });
  return response.fetch.outcome === "undetermined" ? { status: 503 } : { type: response.fetch.contentType!, body: bodies.get(response.fetch.sha256)! };
}

/** What OpenAlex says about where a work can be read. */
export const openCopies = (doi: string, ...urls: string[]): Reply => json({
  id: "https://openalex.org/W1", doi: `https://doi.org/${doi}`, type: "article", ids: {},
  locations: urls.map((url) => ({ is_oa: true, pdf_url: url, landing_page_url: `https://doi.org/${doi}`, version: "publishedVersion", license: null })),
});

// ---- the workers

export interface FakeExtractor extends SourceExtractor {
  /** Hashes of what was extracted, in order. */
  readonly asked: string[];
  version: string;
}
type Extract_ = Parameters<TextExtractor["extract"]>[0];
type Outcome = Awaited<ReturnType<TextExtractor["extract"]>>;

/** Takes the text of `pdf` and `html` above. `instead` answers for some files, or waits. */
export function fakeExtractor(instead: (input: Extract_, count: number) => Outcome | Promise<Outcome> | undefined = () => undefined): FakeExtractor {
  const self: FakeExtractor = {
    asked: [], version: "1",
    identity: async (): Promise<Extractor> => ({ name: "fake", version: self.version, params: hashJson({}) }),
    async extract(input) {
      const said = instead(input, self.asked.push(sha256(input.bytes)));
      if (said) return said;
      const source = new TextDecoder().decode(input.bytes);
      const text = input.format === "pdf" ? source.replace(/^%PDF-1\.7\n/, "") : source.replace(/<head>[\s\S]*?<\/head>|<script[\s\S]*?<\/script>/g, "").replace(/<\/p>/g, "\n\n").replace(/<[^>]*>/g, "").trim();
      const title = /<title>([^<]*)<\/title>/.exec(source)?.[1];
      const metadata = Object.fromEntries([...source.matchAll(/<meta name="([^"]*)" content="([^"]*)">/g)].map(([, name, content]) => [name!, content!]));
      const links = [...source.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(([, href, words]) => ({ href: href!, text: words! }));
      return {
        ok: true, result: {
          text, pages: input.format === "pdf" ? [[0, [...text].length]] : [], sections: [], references: null, citations: [], extractor: { name: "fake", version: self.version, params: hashJson({}) },
          ...(input.format !== "pdf" && { page: { ...(title !== undefined && { title }), metadata, links } }),
        },
      };
    },
  };
  return self;
}

// ---- the server

export interface Called { content: string; output: any; sources: readonly string[]; events: readonly LedgerEvent[] }
export type Report = NonNullable<JobResult["import"]>;
export interface SourceServer extends TestServer {
  readonly core: Core;
  readonly net: FakeNet;
  readonly extractor: FakeExtractor;
  /** The end of a job as its module gave it: JOB hands out results from phase 4 on. */
  finished(job: Ulid): Promise<Report>;
  /** Runs a tool as RUN does: its end is recorded with what it leaves behind. Time passes until it is over. */
  call(tool: string, args: object, options?: { session?: Ulid; signal?: AbortSignal }): Promise<Called>;
  /** Lets the time of the server pass until the promise is settled. */
  passing<T>(work: Promise<T>): Promise<T>;
  readonly events: LedgerEvent[];
}
export interface SourceOptions {
  root?: string;
  site?: Site;
  net?: FakeNet;
  extractor?: FakeExtractor;
  /** The extractor of the server itself instead of a scripted one. */
  realExtractor?: (surroundings: Parameters<typeof createOutside>[0]) => SourceExtractor;
  models?: Models;
  scan?: Scan;
  /** Real time, because the network of the kernel has no other for one request. */
  pageTimeoutMs?: number;
  limits?: Partial<Limits>;
  resolve?: (host: string) => Promise<string[]>;
  config?: (config: ProjectConfig) => ProjectConfig;
  parts?: Partial<Parts>;
  session?: boolean;
}

const none: CreateModule = () => ({});
let starts = 0;

export async function startSources({ root = newProject(), site = () => undefined, net = fakeNet(site), extractor = fakeExtractor(), realExtractor, models, scan, pageTimeoutMs, limits, resolve = async () => ["93.184.215.14"], config = (same) => same, parts, session = true }: SourceOptions = {}): Promise<SourceServer> {
  let core!: Core;
  const jobs = new Map<Ulid, PromiseWithResolvers<Report>>();
  const endOf = (job: Ulid): PromiseWithResolvers<Report> => {
    const known = jobs.get(job) ?? Promise.withResolvers<Report>();
    jobs.set(job, known);
    known.promise.catch(() => {});
    return known;
  };
  let tools: readonly Tool[] = [];
  // A copy of a folder is a new folder, but its server must not make the IDs again that are in the ledger, nor live before it.
  const seams = testSeams(`sources ${starts++}`);
  seams.clock.jump(Math.max(0, Date.parse(ledgerOf(root).at(-1)?.ts ?? "") + 1_000 - seams.clock.now() || 0));
  const server = await startTestServer({
    root, seams, ...(limits && { limits }),
    parts: {
      createJobs(deps) {
        const real = createJobs(deps);
        const watched = (request: JobRequest): JobRequest => ({
          ...request,
          run: async (context) => {
            try {
              const result = await request.run(context);
              endOf(context.job).resolve((result as JobResult).import!);
              return result;
            } catch (error) { endOf(context.job).reject(error); throw error; }
          },
        });
        return Object.assign(real, { start: ((start) => (request: JobRequest) => start(watched(request)))(real.start.bind(real)) });
      },
      createCalls: (ports) => createModelCalls(ports, { providerWaitMs: 1_000 }),
      outside: (around) => ({ ...createOutside(around), net: createServerNet(around, { resolve, transport: net.transport }), extractor: realExtractor?.(around) ?? extractor, ...(models && { models }) }),
      modules: {
        read: none, http: none, review: none, sessions: none, workspace: none, settings: none, audit: none, build: none, release: none, bundle: none,
        sources(given) {
          core = { ...given, site: { ...given.site, config: config(given.site.config) } };
          const module = createSourcesWith(core, { ...(scan && { scan }), ...(pageTimeoutMs !== undefined && { pageTimeoutMs }) });
          tools = module.tools!;
          return module;
        },
      },
      ...parts,
    },
  });
  if (session && !ledgerOf(root).some(({ type }) => type === "session.started")) {
    // A session has the roles of the settings it was begun with, and those are in the ledger.
    const recorded = recordedConfig(core.site.config, endpointOf);
    const hash = hashJson(recorded);
    await core.journal.record((tx) => { tx.append(...(settingsIn(tx).config === hash ? [] : [{ type: "config.recorded", actor: KERNEL_ACTOR, data: { config: recorded, hash } } satisfies NewEvent]), { ...sessionStarted(tx, SESSION), data: { ...sessionStarted(tx, SESSION).data, config: hash } } as NewEvent); });
  }

  const passing = async <T>(work: Promise<T>): Promise<T> => {
    let isOver = false;
    const done = work.finally(() => { isOver = true; });
    done.catch(() => {});
    const patience = performance.now() + 60_000;
    while (!isOver) {
      assert.ok(performance.now() < patience, "nothing happens any more");
      server.seams.clock.advance(100);
      await new Promise((goOn) => { setTimeout(goOn, 0); });
    }
    return done;
  };
  Object.defineProperty(server, "events", { get: () => ledgerOf(root) });
  return Object.assign(server as typeof server & { readonly events: LedgerEvent[] }, {
    core, net, extractor, passing,
    async finished(job: Ulid) {
      const report = await passing(endOf(job).promise);
      await assertDerived(ledgerOf(root), core.blobs);
      return report;
    },
    async call(name: string, args: object, { session: caller = SESSION, signal = new AbortController().signal }: { session?: Ulid; signal?: AbortSignal } = {}): Promise<Called> {
      const tool = tools.find(({ spec }) => spec.name === name);
      assert.ok(tool, `there is no tool ${name}`);
      const finish = await passing(tool.run({ invocation: "01KE0000000000000000000009", session: caller, arguments: args, signal }));
      const { value, events } = await core.journal.record((tx) => finish(tx));
      await assertDerived(ledgerOf(root), core.blobs);
      return { sources: [], ...value, events };
    },
  });
}

export const sessionStarted = (tx: State, session: Ulid, document = DOCUMENT): NewEvent => {
  const [{ continues: _, ...facts }] = SAMPLES["session.started"] as [EventData<"session.started">];
  return { type: "session.started", session, actor: KERNEL_ACTOR, data: { ...facts, ...settingsIn(tx), document } };
};
/** A confirmed plan, so that the extractor has a question. */
export const planned = (question: string, session = SESSION): NewEvent[] => {
  const plan = "01KE00000000000000000000P1";
  return [
    { type: "plan.recorded", actor: KERNEL_ACTOR, session, data: { plan, document: DOCUMENT, version: 1, question, scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "one", title: "One" }] } },
    { type: "plan.confirmed", actor: KERNEL_ACTOR, session, data: { plan, auto: true } },
    { type: "document.created", actor: KERNEL_ACTOR, session, data: { document: DOCUMENT, title: "Review", language: "en", plan } },
  ];
};

/** An `s:` handle as a search or a person would have issued it. */
export async function handleFor(server: SourceServer, id: string, session: Ulid = SESSION): Promise<string> {
  const { value } = await server.core.journal.record((tx) => {
    const known = [...tx.of(sourcesState).handles.values()].find(({ target }) => "id" in target && target.id === id);
    const handle = known?.handle ?? tx.kernel.handles.next("s");
    tx.append({ type: "handle.issued", actor: KERNEL_ACTOR, session, data: { handle, target: known?.target ?? (id.startsWith("url:") ? { kind: "web", id, url: id.slice(4), via: "human" } : { kind: "work", id }) } });
    return handle;
  });
  return value;
}

/** The folder as a crash would leave it now, in a place of its own. */
export function crashed(root: string): string {
  const folder = mkdtempSync(join(tmpdir(), "krc-"));
  after(() => { rmSync(folder, { recursive: true, force: true }); });
  cpSync(root, folder, { recursive: true, filter: (path) => !/\.sock$|ledger\.lock/.test(path) });
  return folder;
}

export const of = <T extends EventType>(events: readonly LedgerEvent[], type: T): LedgerEvent<T>[] => events.filter(({ type: other }) => other === type) as LedgerEvent<T>[];

/** For `assert.rejects`: the tool said no for this reason, in these words. */
export const saysNo = (reason: string, words = /./) => (error: unknown): true => {
  assert.ok(error instanceof ToolDenied || error instanceof ToolFailed, String((error as Error)?.stack ?? error));
  assert.equal(error.reason, reason, error.content);
  assert.match(error.content, words);
  return true;
};

/** Twelve hundred characters about nothing, that begin with a title: enough for the kernel to believe that this is the work. */
export const paper = (title: string, ...passages: string[]): string =>
  [title, "Ada Doe", "Abstract", ...passages, ...Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1} describes how the authors prepared the data, which seeds they used, and how often each of the runs was repeated, so that others can do the same with other machines.`)].join("\n\n");

const WORK = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", openalex: { published: true } };
export interface Paper { readonly doi: string; readonly title: string; readonly url: string; readonly pdf: Reply }
/** Papers with an open copy each. `pdf` is the body as given, or a proper text with the title. */
export function library(...papers: { doi: string; title?: string; body?: string }[]): { site: Site; papers: Paper[] } {
  const all = papers.map(({ doi, title = `${WORK.title} ${doi.replace(/^.*\//, "")}`, body }): Paper => ({ doi, title, url: `https://repo.example.org/${doi.replace(/\W/g, "-")}.pdf`, pdf: body === undefined ? pdf(paper(title)) : { type: "application/pdf", body } }));
  const world = new FakeRegistries(...all.map(({ doi, title }) => ({ ...WORK, doi, title })));
  return {
    papers: all,
    site: registries(world, (url) => {
      if (url.includes("openalex") && url.includes("select=")) { const known = all.find(({ doi }) => decodeURIComponent(url).includes(`doi:${doi}`) || decodeURIComponent(url).includes(doi)); return known && openCopies(known.doi, known.url); }
      return all.find((one) => one.url === url)?.pdf;
    }),
  };
}

/** Every file below a folder of the project. */
export const filesIn = (root: string, folder: string): string[] =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
