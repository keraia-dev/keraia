// SPDX-License-Identifier: AGPL-3.0-only

// The project itself, the ledger as it was written, and the commands of the agent.

import { activeHead, readPolicyFile, roleUsage, sessionsState } from "@keraia/host";
import { hashJson } from "@keraia/kernel/core";
import { endpointOf, familyOf } from "@keraia/providers";
import type { LedgerEvent, ProjectConfig, Role, RoleBinding } from "@keraia/schema";
import type { OutputHead, Project, ShellRun } from "../contract/index.ts";
import { refuse } from "../codes.ts";
import { type Core, type Projected, cursorOf, namedFor } from "../ports/index.ts";
import { displayText } from "../text.ts";
import type { Ask } from "./ask.ts";
import type { RunFact } from "./facts.ts";
import { pageOf } from "./page.ts";
import { bindingView } from "./people.ts";
import { openCounts } from "./queue.ts";
import type { Asking, answers } from "./routes.ts";
import { sessionSummary } from "./sessions.ts";
import { startOf } from "./work-text.ts";

const PREVIEW_BYTES = 2 * 1024;

/** How a new session would fill a role. What a model really is shows only in its answers. */
function bindingOf(config: ProjectConfig, role: Role): RoleBinding {
  const { models } = config;
  const name = namedFor(config, role);
  const model = Object.hasOwn(models, name) ? models[name] : undefined;
  return model ? { method: "llm", provider: model.provider, model: model.model, family: model.family ?? familyOf(model.model), endpoint: endpointOf(model) } : { method: "none" };
}

/** For a client that starts: where the person was. An action on a document itself leads to the end of its active branch. */
function lastUsed({ look: { facts: { acted } }, state }: Ask): Pick<Project, "lastUsed"> {
  const session = acted && (acted.session ?? activeHead(state.of(sessionsState), acted.document)?.id);
  return session === undefined ? {} : { lastUsed: { document: acted!.document, session } };
}

function projectView(ask: Asking): Omit<Project, "cursor"> {
  const { look, core, config, state } = ask;
  const { site } = core;
  const glossary = new Set(site.policy.numbers.glossary);
  for (const { actor, data } of look.kernel.glossary) {
    if (actor.kind !== "human") continue;
    for (const term of data.added) glossary.add(term);
    for (const term of data.removed) glossary.delete(term);
  }
  const named = (role: Role) => bindingView(bindingOf(config, role));
  // Whether there is a sandbox takes a look that starts processes. Until somebody has looked, nothing speaks against one.
  const tools = core.offered(!core.life.status.warnings.some(({ code }) => code === "sandbox_unavailable"));
  const live = [...look.facts.sessions.values()].filter(({ started, ended, asker }) => started && !ended && !asker).reverse();
  return {
    project: core.project, name: displayText(config.project.name), language: config.project.language,
    roles: { generator: named("generator"), ...(namedFor(config, "colleague") !== "none" && { colleague: named("colleague") }), extractor: named("extractor"), checker: named("checker"), auditor: named("auditor") },
    tools: tools.map(displayText), webSearch: tools.includes("web_search") ? config.web.search : "none", confirmQueries: config.web.confirm_queries,
    policy: policyView(core),
    ...(site.received && { received: { origin: site.received.origin, until: site.received.until } }),
    glossary: [...glossary].map(displayText), documents: look.facts.documents.size, sessions: live.map((session) => sessionSummary(ask, session)),
    ...lastUsed(ask), jobs: core.jobs.active?.() ?? [], queue: openCounts(ask), usage: roleUsage(state, config.models),
  };
}

/** The policy in force is the one of the start. What is said about the file is about the file as it is now: a gate reads it again (RELEASE-07). */
function policyView({ site }: Pick<Core, "site">): Project["policy"] {
  const [hash, file] = [hashJson(site.policy), readPolicyFile(site.root)];
  return "problem" in file ? { hash, filledIn: [], refused: file.problem } : { hash, filledIn: file.filledIn };
}

function runView(ask: Ask, { started, ended }: RunFact): ShellRun {
  const { data, session, ts } = started;
  const open = data.invocation !== undefined && ask.look.facts.sessions.get(session!)?.tools.has(data.invocation);
  const end = ended?.data;
  const head = (blob: NonNullable<typeof end>["stdout"]): OutputHead => ({ blob: blob.sha256, preview: ask.draft.fill([blob], (text) => displayText(startOf(text, PREVIEW_BYTES))) });
  const state = !end ? (open ? "running" : "interrupted") : end.timedOut ? "timed_out" : end.stopped ? "killed" : "exited";
  return {
    run: data.run, session: session!, command: ask.draft.fill([data.command], displayText), dir: data.dir === "" ? "." : data.dir, startedAt: ts, state,
    ...(end?.exit !== undefined && { exit: end.exit }), ...(end?.signal !== undefined && { signal: displayText(end.signal) }), ...(end && { durationMs: end.durationMs }),
    changed: end?.changed.map(({ path }) => path) ?? [], ...(end?.changesOmitted !== undefined && { changesOmitted: end.changesOmitted }), ...(end?.leftovers !== undefined && { leftovers: end.leftovers }),
    ...(end && { stdout: head(end.stdout), stderr: head(end.stderr), truncated: end.truncated }),
  };
}

const BEFORE_ALL = -1;

/**
 * Ledger lines as they were written. The end of a page says nothing about the end of the ledger, only `more` does: it is
 * taken from the same state as the page, so a reader that sees `more: false` has everything up to its cursor (READ-13).
 */
function ledgerPage({ history, limits, clock }: Core): Projected<"listLedgerEvents"> {
  return {
    read({ head }, { params: { after, limit, type } }) {
      const from = after === undefined || after === "start" ? { seq: BEFORE_ALL } : history.find(after);
      if (!from) throw refuse("history_diverged", { head: cursorOf(head) });
      const matches = (name: string) => type === undefined || name === type || (type.endsWith(".") ? name.startsWith(type) : name.startsWith(`${type}.`));
      // Lines never change, so the page may be read slice by slice while others are served. It ends where the ledger ended
      // when it was asked for.
      return { later: async () => {
        const events: LedgerEvent[] = [];
        let bytes = 0;
        for (let seq = from.seq; seq < head.seq; await clock.turn()) {
          const batch = history.after(seq, limits.replayBatchBytes);
          if (batch.length === 0) break;
          for (const event of batch) {
            if (event.seq > head.seq) break;
            seq = event.seq;
            if (!matches(event.type)) continue;
            const size = Buffer.byteLength(JSON.stringify(event));
            // One event always fits, or nobody could ever get past a large one.
            if (events.length === limit || (events.length > 0 && bytes + size > limits.ledgerPageBytes)) return page(events, true);
            bytes += size;
            events.push(event);
          }
        }
        return page(events, false);
      } };
    },
  };
}

function page(events: readonly LedgerEvent[], more: boolean) {
  const last = events.at(-1);
  return { events, ...(last && { last: cursorOf(last) }), more };
}

export const projectRoutes = (answer: ReturnType<typeof answers>, core: Core) => ({
  getProject: answer<"getProject">((ask) => projectView(ask)),
  listLedgerEvents: ledgerPage(core),
  listShellRuns: answer<"listShellRuns">((ask, { session, ...paging }) => {
    const all = [...ask.look.facts.runs.values()].filter(({ started }) => started.session !== undefined && (session === undefined || started.session === session)).reverse();
    const { items, nextPage } = pageOf(all, ({ started }) => [-started.seq], [0], paging);
    return { items: items.map((run) => runView(ask, run)), nextPage };
  }),
});
