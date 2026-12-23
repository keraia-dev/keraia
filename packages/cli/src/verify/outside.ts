// SPDX-License-Identifier: AGPL-3.0-only

// What the verifier of the kernel cannot do itself, because the kernel opens no connection and starts no program. Both
// write only into a folder of their own, which goes away afterwards.

import { join } from "node:path";
import { BlobStore, type TextExtractor, systemRuntime } from "@keraia/kernel/core";
import { type NetOptions, createNet } from "@keraia/kernel/net";
import { type Answer, type Question, readAnswer, requestFor } from "@keraia/kernel/registry";
import type { RegistryPort } from "@keraia/audit/verify";
import { RegistryClient } from "@keraia/sources";
import { type Sandbox, WorkerExtractor, detectSandbox, findPython } from "@keraia/workers";

/** The registries of today: no answer that was stored before counts. */
export function registries(folder: string, variables: Readonly<Record<string, string | undefined>>, signal: AbortSignal, options: Partial<NetOptions> = {}): RegistryPort {
  const { KERAIA_CONTACT_EMAIL: contact, OPENALEX_API_KEY: openalexKey } = variables;
  const net = createNet({ blobs: new BlobStore(join(folder, "answers"), systemRuntime), ...options });
  const client = new RegistryClient({ net, fresh: true, signal, contact, openalexKey, ...(options.now && { now: options.now }), ...(options.sleep && { sleep: options.sleep }) });
  return {
    async ask(question) {
      await client.ask([question]);
      signal.throwIfAborted();
      return client.answers.get(question) ?? nobody(question);
    },
  };
}

/** A registry that failed several times is not asked any more. That is silence as well. */
function nobody(question: Question): Answer {
  const { registry, url, accept } = requestFor(question);
  return readAnswer({ registry, fetch: { method: "GET", url, accept, at: new Date(systemRuntime.now()).toISOString(), redirects: [], cached: false, outcome: "undetermined", reason: "offline" } }, undefined)!;
}

/** Takes the text out of a copy, if there is a Python for it. The file is the reader's own, but a stranger made it. */
export async function extractor(folder: string, python: string): Promise<(TextExtractor & { close(): Promise<void> }) | undefined> {
  const found = await findPython(python).catch(() => undefined);
  if (!found) return undefined;
  const status = await detectSandbox(found);
  const sandbox: Sandbox | null = status.active ? status.sandbox : null;
  const worker = new WorkerExtractor({ project: folder, python: found, sandbox });
  return { extract: (input) => worker.extract(input), close: async () => { await worker.close(); sandbox?.close(); } };
}
