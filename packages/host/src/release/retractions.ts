// SPDX-License-Identifier: AGPL-3.0-only

// Asks the registries once more whether the cited works were retracted. Never the cache of answers: a paper may have been
// retracted since. Each result is recorded as soon as it is there, so a gate that is broken off has not asked in vain
// (RELEASE-03, RELEASE-13).

import type { Net } from "@keraia/kernel/net";
import type { SourceId } from "@keraia/schema";
import type { HostPorts, JobContext } from "../ports.ts";
import { askRetraction } from "../tools/sources/register.ts";
import { Registries, type RegistryKeys, unlessAborted } from "../tools/sources/registries.ts";

export type RetractionPorts = Pick<HostPorts, "net" | "clock" | "life" | "journal" | "blobs">;

/** Works that are asked about at the same time. Registries that take lists get up to so many IDs in one request. */
const AT_ONCE = 20;
/**
 * The longest interval that a registry asks for. Whoever paced the requests of an earlier process is gone, and how long
 * ago the last one was, nobody knows. So the first one waits this long after the start.
 */
const LONGEST_INTERVAL_MS = 3_000;

export class Retractions {
  readonly #ports: RetractionPorts;
  readonly #keys: () => RegistryKeys;
  readonly #born: number;

  constructor(ports: RetractionPorts, keys: () => RegistryKeys) {
    this.#ports = ports;
    this.#keys = keys;
    this.#born = ports.clock.monotonic();
  }

  /** Records one result for each work, also that nobody has answered. Returns the IDs of its events. */
  async ask(sources: readonly SourceId[], job: JobContext): Promise<string[]> {
    const { clock, life } = this.#ports;
    const [recorded, queue]: [string[], Iterator<SourceId> & Iterable<SourceId>] = [[], sources.values()];
    let done = 0;
    const show = () => job.progress("asking registries about retractions", done, sources.length);
    show();
    const client = new Registries({ net: this.#live(job.signal), clock, life }, this.#keys()).client();
    const work = async () => {
      for (const source of queue) {
        const events = await askRetraction(this.#ports, client, source, job.signal);
        recorded.push(...events.map(({ id }) => id));
        done += 1;
        show();
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    return recorded;
  }

  #live(signal: AbortSignal): Net {
    const { net, clock } = this.#ports;
    return {
      fetch: async (url, request) => {
        const rest = this.#born + LONGEST_INTERVAL_MS - clock.monotonic();
        if (rest > 0) await unlessAborted(signal, new Promise<void>((resolve) => { clock.after(rest, resolve); }));
        return net.fetch(url, { ...request, maxAgeMs: 0, signal });
      },
    };
  }
}
