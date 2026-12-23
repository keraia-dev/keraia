// SPDX-License-Identifier: AGPL-3.0-only

import type { Projection } from "@keraia/kernel/core";
import { addUsage } from "@keraia/providers";
import type { DocumentId, ModelError, ProjectConfig, Role, Ulid, Usage } from "@keraia/schema";
import type { State } from "../ports.ts";

/** Whose requests these are. Only those of the generator and of a colleague belong to a session: that of a colleague is its conversation. */
export interface UsedBy { role: Role; provider: string; model: string; session: Ulid | undefined; doc: DocumentId | null }
interface Used extends UsedBy { calls: number; unknownCalls: number; tokens: Usage }

/** The provider has turned these away unread, so a missing report means nothing was used. */
const TURNED_AWAY: ReadonlySet<ModelError> = new Set<ModelError>(["auth", "quota", "invalid_request", "rate_limited", "not_isolated"]);

const NOTHING: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Requests and tokens. Every attempt counts, because every attempt can cost. */
const modelUsage: Projection<{ used: Map<string, Used>; open: Map<string, Used> }> = {
  init: () => ({ used: new Map(), open: new Map() }),
  on: {
    "model.requested"({ used, open }, { data: { call, attempt, role, provider, model }, session, doc }) {
      const key = JSON.stringify([role, provider, model, session, doc]);
      let entry = used.get(key);
      if (!entry) used.set(key, entry = { role, provider, model, session, doc, calls: 0, unknownCalls: 0, tokens: NOTHING });
      entry.calls += 1;
      open.set(`${call}/${attempt}`, entry);
    },
    "model.responded"({ open }, { data }) {
      const key = `${data.call}/${data.attempt}`;
      const entry = open.get(key);
      if (!entry) return;
      open.delete(key);
      if (data.usage) entry.tokens = addUsage(entry.tokens, data.usage);
      else if (data.outcome === "ok" || !TURNED_AWAY.has(data.error)) entry.unknownCalls += 1;
      // Requests that the client of a vendor made by itself. It reports no tokens of them, and they are paid for all the same.
      if (data.unasked) {
        entry.calls += data.unasked;
        entry.unknownCalls += data.unasked;
      }
    },
  },
};

export interface RoleUsage extends Usage {
  role: Role;
  /** Requests, each attempt for itself. */
  calls: number;
  /** Requests whose usage nobody knows, such as broken off ones. They are not counted as zero. */
  unknownCalls: number;
  costUsd: string | null;
}

const ROLES: readonly Role[] = ["generator", "colleague", "extractor", "checker", "auditor"];

/** What each role has used, of the requests that `include` picks. There is a row for the colleague only if one was used. */
export function roleUsage(state: State, models: ProjectConfig["models"], include: (by: UsedBy) => boolean = () => true): RoleUsage[] {
  const used = [...state.of(modelUsage).used.values()].filter(include);
  return ROLES.filter((role) => role !== "colleague" || used.some((entry) => entry.role === role)).map((role) => {
    const own = used.filter((entry) => entry.role === role);
    const sum = (of: (entry: Used) => number) => own.reduce((total, entry) => total + of(entry), 0);
    return { role, calls: sum(({ calls }) => calls), unknownCalls: sum(({ unknownCalls }) => unknownCalls), ...own.reduce((total, { tokens }) => addUsage(total, tokens), NOTHING), costUsd: costOf(own, models) };
  });
}

/** Exact, in millionths of what the prices are written in. `null` if a model that was used has no price. */
function costOf(used: readonly Used[], models: ProjectConfig["models"]): string | null {
  if (used.length === 0) return null;
  let digits = 0;
  let cost = 0n;
  for (const { provider, model, tokens } of used) {
    const price = Object.values(models).find((entry) => entry.provider === provider && entry.model === model)?.price;
    if (!price) return null;
    // There is no price of its own for what went through a cache.
    for (const [count, perMillion] of [[tokens.input + tokens.cacheRead + tokens.cacheWrite, price.input], [tokens.output, price.output]] as const) {
      const [whole = "0", fraction = ""] = perMillion.split(".");
      const width = Math.max(digits, fraction.length);
      cost = cost * 10n ** BigInt(width - digits) + BigInt(count) * BigInt(whole + fraction.padEnd(width, "0"));
      digits = width;
    }
  }
  const text = cost.toString().padStart(digits + 7, "0");
  const fraction = text.slice(-(digits + 6)).replace(/0+$/, "");
  return text.slice(0, -(digits + 6)) + (fraction === "" ? "" : `.${fraction}`);
}
