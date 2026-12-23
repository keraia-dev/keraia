// SPDX-License-Identifier: AGPL-3.0-only

// addWebUrls: a person hands addresses to the generator. Nothing is fetched here, and an address that must not be opened
// gets no handle and an answer that says why.

import { HANDED_OVER, type UrlRefusal, checkUrl, documentOf, handOver, handlesOf, recheckUrl, targetOf } from "@keraia/host/sources";
import type { BlobRef, HandleTarget } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { CommandBody, CommandHandler, Core, State } from "../ports/index.ts";

type Target = Extract<HandleTarget, { kind: "web" | "work" }>;
type Looked = { readonly url: string } & ({ readonly target: Target } | { readonly refused: UrlRefusal });
interface Prepared { readonly looked: readonly Looked[]; readonly message: BlobRef }

export function addWebUrls({ blobs }: Pick<Core, "blobs">): CommandHandler<"addWebUrls", Prepared> {
  /** From `decide` to `answer` of the same command. A repetition has only the ledger and the rules that need no list. */
  let last: { key: string; looked: readonly Looked[] } | undefined;
  return {
    async prepare({ body: { urls } }) {
      const looked = await Promise.all(urls.map(async (url): Promise<Looked> => {
        const checked = await checkUrl(url);
        return { url, ...("url" in checked ? { target: targetOf(checked.url, "human") } : checked) };
      }));
      return { looked, message: await blobs.store(HANDED_OVER, { class: "chat" }) };
    },
    decide(tx, { body: { document }, actor, command: { key } }, { looked, message }) {
      if (!documentOf(tx, document)) throw refuse("not_found");
      const targets = looked.flatMap((one) => ("target" in one ? [one.target] : []));
      last = { key, looked };
      if (!handOver(tx, { document, targets, message, actor })) return { changed: false, body: bodyOf(tx, looked) };
      return undefined;
    },
    answer(events, state, { body: { urls }, command: { key } }) {
      if (last?.key === key) return bodyOf(state, last.looked);
      const issued = events.flatMap((event) => (event.type === "handle.issued" && event.data.target.kind === "web" ? [event.data.target] : []));
      return bodyOf(state, urls.map((url): Looked => {
        const checked = recheckUrl(url);
        if ("refused" in checked) return { url, ...checked };
        return { url, target: issued.find((target) => isWithoutKeys(target.url, checked.url)) ?? targetOf(checked.url, "human") };
      }));
    },
  };
}

/** What may be a key or an address of a person in a query is not recorded. */
function isWithoutKeys(recorded: string, given: string): boolean {
  const [a, b] = [new URL(recorded), new URL(given)];
  return a.origin === b.origin && a.pathname === b.pathname && a.search !== b.search && [...a.searchParams].every(([name, value]) => b.searchParams.getAll(name).includes(value));
}

function bodyOf(state: State, looked: readonly Looked[]): CommandBody<"addWebUrls"> {
  return {
    results: looked.map((one) => {
      if ("refused" in one) return { url: one.url, accepted: false, reason: one.refused };
      const [handle] = handlesOf(state, [one.target]);
      return handle === undefined ? { url: one.url, accepted: false, reason: "blocked_domain" } : { url: one.url, accepted: true, handle, kind: one.target.kind };
    }),
  };
}
