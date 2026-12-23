// SPDX-License-Identifier: AGPL-3.0-only

// SRC. The network of the kernel, with the clock of the server and with bodies that go through the writer: the ledger may
// name a body only when it is durable, and a server that cannot write must not collect files.

import { BlobStore, sha256 } from "@keraia/kernel/core";
import { type Net, type NetOptions, createNet } from "@keraia/kernel/net";
import { projectPaths } from "@keraia/kernel/project";
import type { BlobLabel, BlobRef, Sha256 } from "@keraia/schema";
import type { Core } from "../ports/index.ts";

/** The kernel stores a body in the middle of its own work and does not wait. The answer is held back until it is stored. */
class FetchedBodies extends BlobStore {
  readonly #blobs: Core["blobs"];
  readonly #pending = new Map<Sha256, Promise<unknown>>();

  constructor(folder: string, blobs: Core["blobs"]) {
    super(folder);
    this.#blobs = blobs;
  }

  override put(content: string | Uint8Array, label: BlobLabel): BlobRef {
    const ref = { sha256: sha256(content), ...label } as BlobRef;
    const stored = this.#blobs.store(content, label);
    // Whoever waits below gets the error. Without this line it would end the process if nobody did.
    stored.catch(() => {});
    this.#pending.set(ref.sha256, stored);
    return ref;
  }

  async settled(hash: Sha256): Promise<void> {
    await this.#pending.get(hash);
    this.#pending.delete(hash);
  }
}

export type NetSurroundings = Pick<Core, "site" | "clock" | "life" | "blobs">;

/** `replaced` is for tests: another resolver, another transport. */
export function createServerNet({ site, clock, life, blobs }: NetSurroundings, replaced: Pick<NetOptions, "resolve" | "transport" | "offline"> = {}): Net {
  const paths = projectPaths(site.root);
  const bodies = new FetchedBodies(paths.blobs, blobs);
  const leaving = new AbortController();
  life.onLeaving("processes", () => { leaving.abort(); });
  const net = createNet({
    blobs: bodies, cacheDir: paths.httpCache, now: () => clock.now(),
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const cancel = clock.after(ms, () => { resolve(undefined); });
      signal?.addEventListener("abort", () => { cancel(); reject(signal.reason as Error); }, { once: true });
      if (signal?.aborted) { cancel(); reject(signal.reason as Error); }
    }),
    ...replaced,
  });
  return {
    fetch: async (url, request) => {
      const outcome = await net.fetch(url, { ...request, signal: AbortSignal.any(request.signal ? [request.signal, leaving.signal] : [leaving.signal]) });
      if (outcome.outcome !== "undetermined") await bodies.settled(outcome.record.sha256);
      return outcome;
    },
  };
}
