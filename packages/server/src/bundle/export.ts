// SPDX-License-Identifier: AGPL-3.0-only

// An export: one position of the ledger, a file below .keraia/tmp, the offline verifier, the final name, and only then
// `bundle.exported`. A crash before the name leaves something for `clearUnfinished`; one after it a whole bundle, which
// the same export finds again.

import { rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { type BundleChoice, BundleError, type BundleProject, type WrittenBundle } from "@keraia/audit/bundle";
import { releasesState } from "@keraia/host";
import { type CommandId, KERNEL_ACTOR, type Projection, hashJson } from "@keraia/kernel/core";
import { documentState } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { BundleHead, EventData, LedgerEvent, Ulid, VerifyReport } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Body, Job, JobResult, ProjectPath } from "../contract/index.ts";
import { factsOf } from "../fault.ts";
import { type Bundles, type CommandHandler, type Core, type JobContext, type State, bundleView } from "../ports/index.ts";
import { UNFINISHED, bundlesFolder, temporaryFolder } from "./files.ts";
import { inThread } from "./thread.ts";
import { verificationOf } from "./verify.ts";
import type { Work } from "./worker.ts";

type Exported = LedgerEvent<"bundle.exported">;
type Planned = Awaited<ReturnType<Work["plan"]>>;
interface Order { readonly choice: BundleChoice & Required<Pick<BundleChoice, "document">>; readonly signal: AbortSignal; readonly command?: CommandId }
export interface Made extends WrittenBundle { readonly file: ProjectPath; readonly head: BundleHead; readonly answer: VerifyReport }

const NOTHING_PRIVATE = { chat: false, modelTraffic: false, work: false };

/** By the name of the file, the last export of it. The name has a part of the digest. */
const exportsState: Projection<Map<string, Exported>> = {
  init: () => new Map(),
  on: { "bundle.exported": (state, event) => { state.set(event.data.file, event); } },
};
export const findExport = (state: State, id: Ulid): Exported | undefined => [...state.of(exportsState).values()].find((event) => event.id === id);

/** A job that has ended, for an export whose own job nobody remembers. */
export const jobOf = ({ id, ts, data: { document } }: Exported): Job =>
  ({ job: id, kind: "export", state: "succeeded", revision: 1, ...(document !== undefined && { document }), createdAt: ts, startedAt: ts, endedAt: ts, cancelRequested: false });

export type Exporter = ReturnType<typeof createExporter>;

export function createExporter({ site: { root }, journal, outputs, steps, log, random }: Pick<Core, "site" | "journal" | "outputs" | "steps" | "log" | "random">) {
  const { ledger, blobs } = projectPaths(root);
  const temporary = (): string => join(temporaryFolder(root), `${UNFINISHED}${Buffer.from(random(12)).toString("hex")}`);

  /** Writes what is planned, checks the file as anybody else would, and gives it its name. */
  async function make(thread: Work, { file, head, bytes }: Planned, signal: AbortSignal): Promise<Made> {
    const { bavail, bsize } = statfsSync(temporaryFolder(root));
    if (bytes > bavail * bsize) {
      log.write("error", "bundle_no_space", { needed: bytes, free: bavail * bsize });
      throw new Error("the disk has no room for the bundle");
    }
    const unnamed = temporary();
    try {
      await steps.reach("bundle.planned");
      const written = await thread.write(unnamed);
      await steps.reach("bundle.written");
      const answer = await thread.verify(unnamed);
      if (answer.exit !== 0 && answer.exit !== 2) {
        log.write("error", "bundle_not_valid", { exit: answer.exit, ...("steps" in answer && { failed: answer.steps.flatMap(({ step, outcome, reason }) => (outcome === "failed" ? `${step}: ${reason}` : [])).join(", ") }) });
        throw new Error("the bundle does not pass its own verification");
      }
      await steps.reach("bundle.verified");
      signal.throwIfAborted();
      await thread.publish(unnamed, join(bundlesFolder(root), file));
      await steps.reach("bundle.published");
      return { ...written, file: `bundles/${file}`, head, answer };
    } finally {
      rmSync(unnamed, { force: true });
    }
  }

  /** What the exporter says no to, in the words of the API. Everything else is a fault, and the log says which. */
  function refusalOf(error: unknown): unknown {
    if (!(error instanceof BundleError)) return error;
    const { code, items } = error;
    if (code === "release_not_ready" || code === "blob_missing" || code === "blob_corrupt") return refuse(code);
    if (code === "unknown_document" || code === "unknown_release") return refuse("not_found");
    if (code === "exists") return refuse("output_blocked", { files: items.map((path) => `bundles/${path.split("/").at(-1)!}`) });
    log.write("error", "bundle_refused", { code, items: items.length });
    return error;
  }

  const project = (head: BundleProject["head"]): BundleProject => ({ events: join(ledger, "events.jsonl"), blobs, head });

  /** A draft shows the last build. If the document has changed since, it is built first, and the bundle ends with that build. */
  async function plan(thread: Work, { choice, signal }: Order): Promise<Planned> {
    const head = journal.read((state) => ({ seq: state.head.seq, hash: state.head.hash }));
    try {
      return await thread.plan(project(head), choice);
    } catch (error) {
      if (!(error instanceof BundleError && error.code === "not_built") || choice.release !== undefined) throw error;
    }
    const { built } = await outputs.record({ document: choice.document, profile: "draft", signal });
    // The files in out/ follow the last build, as after a crash. What keeps them from it does not concern the bundle.
    await outputs.write(built.data.build).catch((error: unknown) => { log.write("warn", "output_unfinished", { build: built.data.build, ...factsOf(error) }); });
    return thread.plan(project({ seq: built.seq, hash: built.hash }), choice);
  }

  return {
    temporary,
    /** Of a ledger outside the project, about which nothing is recorded. */
    ofCheck: (of: BundleProject, signal: AbortSignal): Promise<Made> =>
      inThread(signal, async (thread) => make(thread, await thread.plan(of, {}), signal)).catch((error: unknown) => { throw refusalOf(error); }),
    async ofDocument(order: Order): Promise<{ event: Exported; made: Made }> {
      const { choice: { document, release, included }, signal, command } = order;
      const made = await inThread(signal, async (thread) => make(thread, await plan(thread, order), signal)).catch((error: unknown) => { throw refusalOf(error); });
      const { file, sha256, bytes, head } = made;
      const data: EventData<"bundle.exported"> = { file, sha256, bytes, format: head.format, profile: head.profile, document, ...(release && { release }), head: head.head, included: { ...NOTHING_PRIVATE, ...included } };
      const { value: known, events } = await journal.record((tx) => {
        const last = tx.of(exportsState).get(file);
        if (last?.data.sha256 === sha256) return last;
        tx.append({ type: "bundle.exported", actor: KERNEL_ACTOR, data });
        return undefined;
      }, command);
      return { event: known ?? events[0] as Exported, made };
    },
  };
}

/** The bundle that a signature has promised. */
export const bundlesOf = ({ journal }: Pick<Core, "journal">, exporter: Exporter): Bundles => ({
  async release(release: Ulid, { signal }: JobContext) {
    const { document, bundle } = journal.read((state) => {
      const found = state.of(releasesState).releases.get(release);
      if (!found) throw new Error(`there is no release ${release}`);
      return { document: found.document, bundle: found.bundle };
    });
    return bundleView(bundle ?? (await exporter.ofDocument({ choice: { document, release }, signal })).event);
  },
});

export function exportBundle({ jobs }: Pick<Core, "jobs">, exporter: Exporter): CommandHandler<"exportBundle"> {
  return {
    decide(tx, { body, command }) {
      const { document, release } = body;
      if (!tx.of(documentState).documents.has(document)) throw refuse("not_found");
      if (release !== undefined) {
        const found = tx.of(releasesState).releases.get(release);
        if (found?.document !== document) throw refuse("not_found");
        if (!found.signed) throw refuse("release_not_ready");
      }
      const equal = `${document}:${hashJson(body)}`;
      const running = jobs.admit("export", equal, document);
      const job = running ?? jobs.start({ kind: "export", equal, document, run: ({ signal, progress }) => run(body, { signal, command }, progress) });
      return { changed: running === undefined, body: { job: jobs.view(job)! } };
    },
    // Only `bundle.exported` is recorded under the key, so whoever repeats it after a restart has a bundle.
    answer: (events) => ({ job: jobOf(events[0] as Exported) }),
  };

  async function run({ document, release, includeChat, includeModelTraffic, includeWork }: Body<"exportBundle">, order: Omit<Order, "choice">, progress: JobContext["progress"]): Promise<JobResult> {
    progress("writing the bundle", 0);
    const included = { chat: includeChat, modelTraffic: includeModelTraffic, work: includeWork };
    const { event, made: { file, answer } } = await exporter.ofDocument({ ...order, choice: { document, ...(release && { release }), included } });
    return { bundle: bundleView(event), verification: verificationOf(file, answer) };
  }
}
