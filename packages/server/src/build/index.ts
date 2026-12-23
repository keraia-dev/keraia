// SPDX-License-Identifier: AGPL-3.0-only

// BUILD. startBuild and its job: record a draft of the document, then write its files to out/.

import { type CommandId, hashJson } from "@keraia/kernel/core";
import { documentState, draftBuild, isIncluded } from "@keraia/kernel/document";
import type { Slug, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Body, Build, Job, JobResult } from "../contract/index.ts";
import type { CommandHandler, Core, CreateModule, JobRequest, Transaction } from "../ports/index.ts";
import { type Built, PDF, buildsOf, contentsOf, findBuild } from "./builds.ts";

const TARGETS = ["review", "clean"] as const;
type Wishes = Body<"startBuild">;

/** After whatever changes the documents, because nobody waits for a file. */
const LAST = 90;

export const createBuild: CreateModule = (core) => {
  core.jobs.recall?.((state, id) => {
    const event = findBuild(state, id);
    return event?.data.profile === "draft" ? { ...jobOf(event), result: { build: resultOf(event) } } : undefined;
  });
  return {
    routes: { startBuild: { command: startBuild(core) } },
    recovery: [{ name: "outputs", order: LAST, before: core.outputs.finish, closing() {} }],
  };
};

function startBuild({ jobs, journal, outputs, steps }: Pick<Core, "jobs" | "journal" | "outputs" | "steps">): CommandHandler<"startBuild"> {
  /** By document, the job that has made the last build here, because its result can still be read. */
  const makers = new Map<Slug, { build: Ulid; job: Ulid }>();
  return {
    decide(tx, { params: { document }, body, command }) {
      if (!tx.of(documentState).documents.has(document)) throw refuse("not_found");
      const wishes: Wishes = { targets: TARGETS.filter((target) => body.targets.includes(target)), pdf: body.pdf, replaceModified: body.replaceModified };
      const equal = `${document}:${hashJson(wishes)}`;
      const running = jobs.admit("build", equal, document);
      if (running !== undefined) return { changed: false, body: { job: jobs.view(running)! } };
      outputs.check(tx, document, wishes);
      const done = finished(tx, document, wishes);
      const maker = makers.get(document);
      if (done) return { changed: false, body: { job: (maker?.build === done.data.build && jobs.view(maker.job)) || jobOf(done) } };
      const job = jobs.start({ kind: "build", equal, document, run: runBuild(document, wishes, command) });
      return { changed: true, body: { job: jobs.view(job)! } };
    },
    // Only `document.built` is recorded under the key, so whoever repeats it after a restart has a build that was made.
    answer: (events) => ({ job: jobOf(events[0] as Built) }),
  };

  /** The last build, if another one now would give the same files and all of them are where they belong. */
  function finished(tx: Transaction, document: Slug, { targets, pdf }: Wishes): Built | undefined {
    const { last, head } = buildsOf(tx, document)!;
    if (last?.data.profile !== "draft") return undefined;
    if (pdf && outputs.typesets && !last.data.files.some(({ path }) => path === PDF)) return undefined;
    // The report names every file with its hash and the version of every rule.
    return outputs.view(tx, document).state === "current" && hashJson(draftBuild(tx.kernel, head, targets).report) === last.data.report.sha256 ? last : undefined;
  }

  function runBuild(document: Slug, wishes: Wishes, command: CommandId): JobRequest<JobResult>["run"] {
    return async ({ job, signal, progress }) => {
      // A job may begin at once, but not inside the command that starts it. Or it has waited, and files were edited meanwhile.
      await steps.reach("build.begin");
      journal.read((state) => outputs.check(state, document, wishes));
      progress("building", 0);
      const { built, pdf } = await outputs.record({ document, profile: "draft", ...wishes, command, signal });
      makers.set(document, { build: built.data.build, job });
      progress("writing files", 0, contentsOf(built).length);
      const { notWritten } = await outputs.write(built.data.build, wishes);
      if (notWritten.length > 0) throw refuse("output_modified", { files: [...notWritten] });
      return { build: resultOf(built, pdf) };
    };
  }
}

/** A job that has ended, for a build whose own job nobody remembers. */
const jobOf = ({ ts, data: { build, document } }: Built): Job =>
  ({ job: build, kind: "build", state: "succeeded", revision: 1, document, createdAt: ts, startedAt: ts, endedAt: ts, cancelRequested: false });

/** `pdf` is what became of the wish for one. Later only a PDF that is there tells of it. */
function resultOf(event: Built, wish?: "built" | "no_tex" | "failed"): Build {
  const { build, document, profile, targets, ir, labels } = event.data;
  const files = contentsOf(event).map(({ path, content }) => ({ path: `out/${document}/${path}`, sha256: content.sha256 }));
  const pdf = files.find(({ path }) => path.endsWith(`/${PDF}`));
  const state = wish ?? (pdf && "built");
  return {
    build, document, profile, targets, documentHash: ir.sha256, files, omitted: labels.filter((label) => !isIncluded({ result: label }, "clean")).length,
    ...(state && { pdf: { state, ...pdf } }),
  };
}
