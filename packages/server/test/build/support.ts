// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of BUILD share: a project with a real document, a server with no module but BUILD on it, and a desk
// that goes on writing the document while the server runs.

import { setDefaultTimeout } from "bun:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { BlobStore, HandleIssuer, type Ledger, handleIndex } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { EventData, LedgerEvent, Ulid } from "@keraia/schema";
import { Desk, KERNEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import { example } from "../../../kernel/test/document/support/example.ts";
import type { Parts } from "../../src/app.ts";
import { createBuild } from "../../src/build/index.ts";
import { type Typesetter, createOutputs } from "../../src/build/outputs.ts";
import type { Document, JobResult, Ok } from "../../src/contract/index.ts";
import { createJobs } from "../../src/jobs/index.ts";
import { type CreateModule, HumanContext, type Journal, type Outputs, type ServerJobs } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import type { TestSeams } from "../support/seams.ts";
import type { CallOptions } from "../support/client.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

setDefaultTimeout(120_000);

export type { Desk };
export const DOCUMENT = "review";
export const REPORT = "build-report.json";

const none: CreateModule = () => ({});
const modules: Parts["modules"] = { read: none, http: none, sessions: none, sources: none, workspace: none, settings: none, review: none, audit: none, build: createBuild, release: none, bundle: none };

export type Ended = { ok: true; result: JobResult } | { ok: false; code: string; files: unknown };
export interface BuildServer extends TestServer {
  readonly outputs: Outputs;
  readonly journal: Journal;
  readonly jobs: ServerJobs;
  /** `output` of `getDocument`. */
  output(): Document["output"];
  start(body?: CallOptions<"startBuild">["body"], options?: Omit<CallOptions<"startBuild">, "body" | "params">): Promise<Ok<"startBuild">>;
  /** What became of a job. */
  end(job: Ulid): Promise<Ended>;
  /** Starts a build that has to succeed and waits for it. */
  build(body?: CallOptions<"startBuild">["body"]): Promise<NonNullable<JobResult["build"]>>;
}

interface Options { root: string; desk?: Desk; seams?: TestSeams; typesetter?: Typesetter }

/** Two servers must not use one key, and neither must know that a test wrote this. */
let commands = 0;

/** A server on the project. The desk, if given, records through it from now on. */
export async function serve({ root, desk, seams, typesetter }: Options): Promise<BuildServer> {
  let given: { outputs: Outputs; journal: Journal; jobs: ServerJobs } | undefined;
  const ended = new Map<Ulid, Promise<Ended>>();
  let journal: Journal;
  let outputs: Outputs;
  desk?.project.close();
  const server = await startTestServer({
    root, ...(seams && { seams }),
    parts: {
      modules,
      createOutputs(deps) {
        journal = deps.journal;
        return outputs = createOutputs({ ...deps, ...(typesetter && { typesetter }) });
      },
      createJobs(deps) {
        const jobs = createJobs(deps);
        const start: ServerJobs["start"] = (request) => {
          const end = Promise.withResolvers<Ended>();
          const id = jobs.start({ ...request, async run(job) {
            const running = request.run(job);
            end.resolve(running.then((result): Ended => ({ ok: true, result: result as JobResult }), (error): Ended => ({ ok: false, code: error.code ?? error.name, files: error.details?.files })));
            return running;
          } });
          ended.set(id, end.promise);
          return id;
        };
        const all = Object.assign(Object.create(jobs) as typeof jobs, { start });
        given = { get outputs() { return outputs; }, get journal() { return journal; }, jobs: all };
        return all;
      },
    },
  });
  const { records, client } = server;
  if (desk) attach(desk, server);
  const start: BuildServer["start"] = async (body = {}, options = {}) => (await client.call("startBuild", { params: { document: DOCUMENT }, body, ...options })).ok();
  const end = (job: Ulid) => ended.get(job) ?? assert.fail(`nobody started ${job}`);
  return {
    ...server, outputs: given!.outputs, journal: given!.journal, jobs: given!.jobs, start, end,
    output: () => records.history.read((state) => given!.outputs.view(state, DOCUMENT)),
    async build(body) {
      const { job } = await start(body);
      const ended = await end(job.job);
      assert.ok(ended.ok, JSON.stringify(ended));
      return ended.result.build!;
    },
  };
}

/** The person at the desk is the one of the kernel's tests. */
const human = HumanContext.of({ username: "reader" });

function attach(desk: Desk, { root, records: { history, writer } }: TestServer): void {
  const paths = projectPaths(root);
  const ledger = {
    get head() { return history.head; },
    get events() { return ledgerOf(root); },
    project: ((projection) => history.read((state) => state.of(projection))) as Ledger["project"],
    append: ((events, command) => writer.commit((tx) => tx.append(...events), { human, command: command ?? { key: `desk-${String(commands++).padStart(20, "0")}`, fingerprint: `hmac-sha256:${"0".repeat(64)}` } }).events) as Ledger["append"],
  } as unknown as Ledger;
  Object.assign(desk, { project: { ...desk.project, ledger, blobs: new BlobStore(paths.blobs, desk.runtime), handles: new HandleIssuer(ledger.project(handleIndex), desk.runtime.random), close() {} } });
}

/** The document of the kernel's tests: every kind of claim and label, two sections, two sources. */
export function project(): ReturnType<typeof example> & { root: string } {
  const made = example();
  return { ...made, root: made.desk.project.paths.root };
}

/** The same project in another folder, where nobody has it open. */
export function copyOf(root: string): string {
  const copy = mkdtempSync(join(tmpdir(), "krb-"));
  after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(root, copy, { recursive: true, filter: (path) => !path.endsWith("server.sock") && !path.endsWith("ledger.lock") });
  return copy;
}

/** A project whose files are those of build N while the document has changed, and the bytes of the next build. */
export async function changed(): Promise<{ root: string; old: Record<string, string>; next: Record<string, string> }> {
  const { root, desk } = project();
  const { build, stop } = await serve({ root, desk });
  await build();
  const old = files(root);
  desk.write("Only this is left.", { section: "limits", title: "Limits" });
  await stop();
  const undisturbed = copyOf(root);
  const other = await serve({ root: undisturbed });
  await other.build();
  await other.stop();
  return { root, old, next: files(undisturbed) };
}

export const out = (root: string, ...path: string[]): string => join(root, "out", DOCUMENT, ...path);
export const read = (root: string, path: string): string => readFileSync(out(root, path), "utf8");

/** Every file in the folder of the document, by its path. */
export function files(root: string, folder = out(root)): Record<string, string> {
  if (!existsSync(folder)) return {};
  const names = (readdirSync(folder, { recursive: true }) as string[]).filter((name) => statSync(join(folder, name)).isFile()).sort();
  return Object.fromEntries(names.map((name) => [name, readFileSync(join(folder, name), "utf8")]));
}

export const buildsIn = (root: string): LedgerEvent<"document.built">[] => ledgerOf(root).filter((event): event is LedgerEvent<"document.built"> => event.type === "document.built");

/** What the blobs of a recorded build say should be in the folder. */
export function recorded(root: string, { files: built, report }: EventData<"document.built">): Record<string, string> {
  const blobs = new BlobStore(projectPaths(root).blobs);
  return Object.fromEntries([...built, { path: REPORT, content: report }].map(({ path, content }): [string, string] => [path, blobs.getText(content)]).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The gate has judged this build, and the person signs it. */
export function sign(desk: Desk, { build, document, ir }: EventData<"document.built">): void {
  const release = desk.id();
  desk.record({ type: "release.started", actor: KERNEL, data: { release, document } });
  desk.record({ type: "release.gated", actor: KERNEL, data: { release, document, ir: ir.sha256, build, outcome: "ready", obligations: [] } });
  const statement = { authorial: [], acceptedUnverified: [], signed: [], signedAgainstAuditor: [], overrides: [], acknowledged: [], rejected: [], retracted: [], webSources: [], glossaryTerms: [] };
  desk.record({ type: "release.signed", actor: PERSON, data: { release, document, ir: ir.sha256, build, statement } });
}
