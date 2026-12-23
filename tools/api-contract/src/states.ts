// SPDX-License-Identifier: AGPL-3.0-only

// examples/session.state.jsonl, from which the mock answers queries, against the two other records of the same session:
// the answers in session.http.jsonl, and `affected` in the frames of session.sse.jsonl.

import { isDeepStrictEqual } from "node:util";
import { Report, readDoc } from "./contract.ts";

const lines = (name: string): any[] => readDoc(`examples/${name}`).trim().split("\n").map((line) => JSON.parse(line));

export function checkStates(report: Report): string {
  const frames = lines("session.sse.jsonl");
  const changes = lines("session.state.jsonl");
  const exchanges = lines("session.http.jsonl");
  const seqOf = (cursor: string): number => Number(cursor.split(".")[0]);
  const state = new Map<string, any>();
  const labels = new Map<string, string>();
  const open = exchanges.filter(({ n, request, response }) => n > 4 && request.method === "GET" && response.body?.cursor);
  const compared = new Set<number>();
  let next = 0;
  let named = 0;
  let affected: any[] = [];

  report.test("frames", frames.some(({ n }, i) => n !== i + 1) && "are not numbered one by one");
  report.test("changes", changes.some(({ from }, i) => i > 0 && from < changes[i - 1].from) && "are not in order");
  for (const { n, by, frame } of frames) {
    for (; changes[next]?.from <= n; next++) {
      const { path, set, drop = [], put } = changes[next];
      const now = state.get(path) ?? {};
      if (put) now.entries = [...(now.entries ?? []).filter((old: any) => !put.some((item: any) => item.seq === old.seq)), ...put].sort((a: any, b: any) => b.seq - a.seq);
      else Object.assign(now, set);
      for (const field of drop) delete now[field];
      state.set(path, now);
    }
    if (n < changes[0].from) continue;

    // An answer was read somewhere between its cursor and the next event.
    const seq = frame.event === "ledger" ? frame.data.seq : undefined;
    for (const { n: number, name, request, response } of open) {
      const { cursor, ...body } = response.body;
      const [path, query] = request.path.split("?");
      const last = frames.slice(0, n).findLast((f: any) => f.frame.event === "ledger").frame.data.seq;
      if (last !== seqOf(cursor) || compared.has(number)) continue;
      const now = state.get(path);
      if (now === undefined) continue;
      if (query?.includes("kind=") || isDeepStrictEqual(body, now)) compared.add(number);
      else if (frames[n]?.frame.event === "ledger" || n === frames.length) report.test(`#${number} ${name}`, `differs in ${Object.keys({ ...body, ...now }).filter((key) => !isDeepStrictEqual(body[key], now[key])).join(", ")}`);
    }

    // `affected` against the difference in what `getClaim` answers.
    const changed: string[] = [];
    for (const [path, claim] of state) {
      if (!path.startsWith("/v1/claims/")) continue;
      const key = [claim.version, claim.label, claim.by, claim.basis].join();
      if (labels.get(claim.claim) !== key) changed.push(claim.claim);
      labels.set(claim.claim, key);
    }
    if (seq !== undefined && n > changes[0].from) {
      affected.push(...(frame.data.affected?.claims ?? []));
      // The events of one command are written together, and the state follows after the last one.
      if (by !== undefined && frames[n]?.by === by && frames[n].frame.event === "ledger") continue;
      const claims = affected.map((c) => c.claim);
      named += claims.length;
      report.test(`frame ${n} ${frame.data.type}`, changed.sort().join() !== claims.sort().join() && `changes ${changed.join(", ") || "nothing"} and names ${claims.join(", ") || "nothing"}`);
      for (const c of affected) report.test(`frame ${n} label of ${c.claim}`, state.get(`/v1/claims/${c.claim}`)?.label !== c.label && "is another one in the state");
      affected = [];
    } else report.test(`frame ${n} ${frame.event}`, changed.length > 0 && "changes a label without an event");
  }
  for (const { n, name } of open) report.test(`#${n} ${name}`, !compared.has(n) && "has no state to compare with");
  return `${compared.size} recorded answers found again, ${named} claims in \`affected\` where a label or basis changed and nowhere else`;
}
