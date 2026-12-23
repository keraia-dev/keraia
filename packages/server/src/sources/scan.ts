// SPDX-License-Identifier: AGPL-3.0-only

import type { LibraryScan } from "@keraia/sources";

export type Scan = (folder: string, signal: AbortSignal) => Promise<LibraryScan>;

/** Ends the thread when it has answered, when it breaks and when nobody waits any more. */
export const scanInThread: Scan = (folder, signal) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./scan-worker.ts", import.meta.url).href);
  const end = () => {
    signal.removeEventListener("abort", abort);
    worker.terminate();
  };
  const abort = () => { end(); reject(signal.reason as Error); };
  signal.addEventListener("abort", abort, { once: true });
  worker.onmessage = ({ data }: { data: LibraryScan }) => { end(); resolve(data); };
  worker.onerror = () => { end(); reject(new Error("the scan of the library broke")); };
  worker.postMessage(folder);
});
