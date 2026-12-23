// SPDX-License-Identifier: AGPL-3.0-only

// The thread of one bundle. It reads a prefix of the ledger, and streams and hashes blobs, while the server goes on
// (BUNDLE-01). One question at a time: the next one comes after the answer to the last.

import { type BundleChoice, BundleError, type BundlePlan, type BundleProject, planBundle, publishBundle, writeBundle } from "@keraia/audit/bundle";
import { verifyBundle } from "@keraia/audit/verify";
import { systemSeams } from "../seams.ts";

declare const self: { onmessage: ((event: { data: Question }) => void) | null; postMessage(answer: Answer): void };

const { sync } = systemSeams().sync;
let plan: BundlePlan | undefined;

/** What the thread can be asked for. Only plain data goes in and out, so the plan itself stays here. */
const WORK = {
  async plan(project: BundleProject, choice: BundleChoice) {
    const { file, head, bytes } = plan = await planBundle(project, choice);
    return { file, head, bytes };
  },
  write: (file: string) => writeBundle(plan!, file, { sync }),
  verify: (path: string) => verifyBundle(path),
  publish: async (from: string, to: string) => publishBundle(from, to, { sync }),
};

export type Work = typeof WORK;
export interface Question { readonly name: keyof Work; readonly input: readonly unknown[] }
export type Answer = { readonly value: unknown } | { readonly refused: Pick<BundleError, "code" | "message" | "items"> } | { readonly broke: string };

self.onmessage = ({ data: { name, input } }) => {
  (WORK[name] as (...input: readonly unknown[]) => Promise<unknown>)(...input).then(
    (value) => { self.postMessage({ value }); },
    (error: unknown) => { self.postMessage(error instanceof BundleError ? { refused: { code: error.code, message: error.message, items: error.items } } : { broke: String(error) }); },
  );
};
