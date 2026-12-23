// SPDX-License-Identifier: AGPL-3.0-only

// Checks the checker: damages recorded answers and frames in many places. Each damage must be noticed, otherwise the
// contract is too loose there, and a server could send something wrong that still counts as valid.

import { FRAME, deref, mismatch, route } from "./contract.ts";

/** Fields that take any content on purpose. */
const FREE: [where: RegExp, why: string][] = [
  [/^ledgerPage .*\/events\/0\/data/, "a ledger line as recorded; packages/schema describes it"],
  [/\/nextPage$/, "a page token is an opaque string or null"],
];

export interface MutationResult { total: number; free: number; missed: string[] }

export function mutate(exchanges: any[], frames: any[]): MutationResult {
  const result: MutationResult = { total: 0, free: 0, missed: [] };
  const one = (name: string, schema: any, original: any): void => {
    const places: string[][] = [];
    (function walk(node: any, path: string[]): void {
      if (Array.isArray(node)) {
        if (node.length > 0) walk(node[0], [...path, "0"]);
      } else if (node !== null && typeof node === "object")
        for (const key of Object.keys(node)) {
          places.push([...path, key]);
          walk(node[key], [...path, key]);
        }
    })(original, []);
    for (const place of places) {
      const damage = (what: string, change: (parent: any, key: string) => void): void => {
        const copy = structuredClone(original);
        change(place.slice(0, -1).reduce((node, key) => node[key], copy), place.at(-1)!);
        result.total++;
        if (mismatch(schema, copy)) return;
        const where = `${name} ${what} /${place.join("/")}`;
        if (FREE.some(([pattern]) => pattern.test(where))) result.free++;
        else result.missed.push(where);
      };
      damage("an unknown field beside", (parent, key) => (parent[`${key}X`] = parent[key]));
      damage("another type at", (parent, key) => (parent[key] = Array.isArray(parent[key]) ? { bad: 1 } : typeof parent[key] === "string" ? 12345 : "\u0000bad"));
    }
  };
  const kinds = new Map(frames.map((frame) => [`${frame.event} ${frame.data.type ?? ""}`.trim(), frame]));
  for (const [kind, frame] of kinds) one(kind, FRAME, frame);
  for (const { name, request, response } of exchanges) {
    const schema = deref(route(request.method, request.path)?.op.responses[response.status])?.content?.["application/json"]?.schema;
    if (schema && response.body) one(name, schema, response.body);
  }
  return result;
}
