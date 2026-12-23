// SPDX-License-Identifier: AGPL-3.0-only

// checkBibliography: what `keraia-kernel check-bib` does, for a file that a client sends. Its ledger lies below
// .keraia/tmp for as long as it takes to make a bundle of it.

import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { BlobStore } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { type CheckedEntry, checkBibliography as check, readBibliography, recordCheck } from "@keraia/sources";
import type { BibliographyReport, Body, Bundle, CheckState } from "../contract/index.ts";
import { type CommandHandler, type Core, type JobContext, cursorOf } from "../ports/index.ts";
import { displayText } from "../text.ts";
import type { Exporter } from "./export.ts";
import { asking, remembering } from "./registries.ts";

export function checkBibliography(core: Pick<Core, "jobs" | "site" | "net" | "clock" | "random">, exporter: Exporter): CommandHandler<"checkBibliography"> {
  const { jobs, clock, random, site: { root } } = core;
  return {
    decide(_, { body, command: { key } }) {
      jobs.admit("check_bibliography", key);
      const job = jobs.start({ kind: "check_bibliography", equal: key, run: async (context) => ({ bibliography: await run(body, context) }) });
      return { changed: true, body: { job: jobs.view(job)! } };
    },
    answer() { throw new Error("a check of a bibliography leaves no event"); },
  };

  async function run({ name, content, consentOnline, bundle }: Body<"checkBibliography">, { signal, progress }: JobContext): Promise<BibliographyReport> {
    const path = basename(name);
    const bibliography = readBibliography({ path, content });
    const registries = (consentOnline ? asking : remembering)(core, signal);
    const { entries, summary: { pass, fail, inconclusive }, undefinedKeys, problems } = await check(bibliography, registries, (done, total) => { progress("asking the registries", done, total); });
    // Whoever was cut off would otherwise read silence as an answer.
    signal.throwIfAborted();
    return {
      name: displayText(name), sha256: bibliography.sha256, counts: { pass, fail, inconclusive }, entries: entries.map(shown),
      unread: problems.map(({ code, detail, line }) => ({ code, detail: displayText(detail), line })),
      missingKeys: [...new Set(undefinedKeys.map(({ key }) => displayText(key)))],
      ...(bundle && { bundle: await bundled() }),
    };

    async function bundled(): Promise<Bundle> {
      progress("writing the bundle", 0);
      const folder = exporter.temporary();
      try {
        const paths = projectPaths(folder);
        const events = recordCheck(paths, {
          path, bibliography, checks: entries.map(({ checks }) => checks), answers: new BlobStore(projectPaths(root).blobs),
          // The folder does not outlive the job, so nothing in it has to survive the power.
          runtime: { now: () => clock.now(), random, sync: () => {} },
        });
        const { seq, hash } = events.at(-1)!;
        const { file, sha256, bytes, head } = await exporter.ofCheck({ events: join(paths.ledger, "events.jsonl"), blobs: paths.blobs, head: { seq, hash } }, signal);
        return { file, sha256, bytes, format: head.format, profile: head.profile, head: cursorOf(head.head), at: new Date(clock.now()).toISOString() };
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }
  }
}

function shown({ entry: { key, csl }, verdict, checks, corrections, resolved }: CheckedEntry): BibliographyReport["entries"][number] {
  const stateOf = (code: string): CheckState => {
    const found = checks.find((check) => check.code === code);
    return found ? { state: found.verdict, ...("reason" in found && found.reason !== undefined && { reason: found.reason }) } : { state: "pending" };
  };
  const newer = corrections.find(({ why }) => why === "newer_version" || why === "published_version")?.source;
  return {
    key: displayText(key), title: displayText(csl.title ?? ""), verdict, identity: stateOf("D-ID"), integrity: stateOf("D-RETRACT"),
    ...(newer !== undefined && { newerVersion: newer }), ...(resolved !== undefined && { resolved }),
  };
}
