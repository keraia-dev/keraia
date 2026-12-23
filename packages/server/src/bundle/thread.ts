// SPDX-License-Identifier: AGPL-3.0-only

import { BundleError } from "@keraia/audit/bundle";
import type { Answer, Question, Work } from "./worker.ts";

/** Runs `work` with a thread of its own, which ends with it. An abort ends both at once. */
export async function inThread<T>(signal: AbortSignal, work: (thread: Work) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
  const ended = Promise.withResolvers<never>();
  // Between two questions nobody waits for it.
  ended.promise.catch(() => {});
  const abort = () => { ended.reject(signal.reason); };
  signal.addEventListener("abort", abort, { once: true });
  worker.onerror = () => { ended.reject(new Error("the thread of a bundle broke")); };

  const ask = (name: Question["name"]) => (...input: readonly unknown[]) => Promise.race([ended.promise, new Promise<never>((resolve, reject) => {
    worker.onmessage = ({ data }: { data: Answer }) => {
      if ("value" in data) resolve(data.value as never);
      else reject("refused" in data ? new BundleError(data.refused.code, data.refused.message, data.refused.items) : new Error(data.broke));
    };
    worker.postMessage({ name, input } satisfies Question);
  })]);
  try {
    return await work({ plan: ask("plan"), write: ask("write"), verify: ask("verify"), publish: ask("publish") });
  } finally {
    signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
