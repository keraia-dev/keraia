// SPDX-License-Identifier: AGPL-3.0-only

import { registryKeys } from "@keraia/host/sources";
import { BlobStore } from "@keraia/kernel/core";
import { type Net, createNet } from "@keraia/kernel/net";
import { projectPaths } from "@keraia/kernel/project";
import { type Answer, type Question, readAnswer, requestFor } from "@keraia/kernel/registry";
import type { RegistryPort } from "@keraia/audit/verify";
import { RegistryClient } from "@keraia/sources";
import type { Core } from "../ports/index.ts";

type Around = Pick<Core, "net" | "clock" | "site">;

/** The registries as they are today, for one job. */
export function asking({ net, clock, site: { config } }: Around, signal: AbortSignal): RegistryClient {
  const { contact, openalex } = registryKeys(config);
  return client(net, { clock }, signal, { contact, openalexKey: openalex, sleep: (ms) => new Promise((resolve) => { clock.after(ms, () => { resolve(undefined); }); }) });
}

/** Knows only what the project has asked before. */
export function remembering({ clock, site: { root } }: Around, signal: AbortSignal): RegistryClient {
  const { blobs, httpCache } = projectPaths(root);
  return client(createNet({ blobs: new BlobStore(blobs), cacheDir: httpCache, offline: true, now: () => clock.now() }), { clock }, signal, { fresh: false, sleep: async () => {} });
}

const client = (net: Net, { clock }: Pick<Around, "clock">, signal: AbortSignal, more: Omit<ConstructorParameters<typeof RegistryClient>[0], "net">): RegistryClient =>
  new RegistryClient({ net, fresh: true, signal, now: () => clock.now(), ...more });

export const portOf = (registries: RegistryClient, signal: AbortSignal): RegistryPort => ({
  async ask(question) {
    await registries.ask([question]);
    signal.throwIfAborted();
    return registries.answers.get(question) ?? silence(question, registries.now());
  },
});

/** A registry that failed several times is not asked any more. That is silence as well. */
function silence(question: Question, now: number): Answer {
  const { registry, url, accept } = requestFor(question);
  return readAnswer({ registry, fetch: { method: "GET", url, accept, at: new Date(now).toISOString(), redirects: [], cached: false, outcome: "undetermined", reason: "offline" } }, undefined)!;
}
