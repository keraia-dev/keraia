// SPDX-License-Identifier: AGPL-3.0-only

// All files that repeat the ledger are made again with the code of the exporter, and compared by their hashes.

import { createHash } from "node:crypto";
import type { BundleHead } from "@keraia/schema";
import { EVENTS_PATH, EXCLUDED_PATH, HEAD_PATH, REPORT_PATH, madeFiles } from "../bundle/files.ts";
import type { Pace } from "../bundle/limits.ts";
import type { ChainItem } from "../bundle/refs.ts";
import { type Container, hashOfPath } from "./container.ts";
import type { Findings } from "./findings.ts";
import type { Texts } from "./texts.ts";

/** These have a step of their own. */
const ELSEWHERE: ReadonlySet<string> = new Set([EVENTS_PATH, HEAD_PATH, EXCLUDED_PATH].map((name) => `data/${name}`));

export async function checkDerived(container: Container, items: readonly ChainItem[], head: BundleHead, texts: Texts, findings: Findings, pace: Pace, onProgress: (step: "derived" | "report", done: number, total: number) => void): Promise<void> {
  const made = madeFiles({ events: items, blobs: texts }, head);
  const report = `data/${REPORT_PATH}`;
  const differs = (path: string, detail: string) => (path === report ? findings.add("report", "report_differs", { path, detail }) : findings.add("derived", "file_differs", { path, detail }));
  let done = 0;
  for (const [name, parts] of made) {
    const path = `data/${name}`;
    if (ELSEWHERE.has(path)) continue;
    const found = container.read.get(path);
    if (!found) differs(path, "the ledger gives this file, and it is not there");
    else {
      const hash = createHash("sha256");
      try {
        for (const part of parts()) { hash.update(part); await pace.step(); }
      } catch (error) {
        // It can only be made from a ledger and blobs that are whole. If nothing else is wrong with them, the fault is here.
        if (pace.signal?.aborted || "syscall" in (error as Error) || !findings.isBroken) throw error;
        hash.update("\0");
      }
      if (`sha256:${hash.digest("hex")}` !== found.sha256) differs(path, "not what the ledger gives");
    }
    onProgress(path === report ? "report" : "derived", ++done, made.size);
  }
  for (const path of container.read.keys()) if (path.startsWith("data/") && !ELSEWHERE.has(path) && !hashOfPath(path) && !made.has(path.slice("data/".length))) differs(path, "the ledger does not give this file");
}
