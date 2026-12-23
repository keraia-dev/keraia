// SPDX-License-Identifier: AGPL-3.0-only

// What models.dev says about the models of our services: limits, abilities, prices. A pinned copy, made by snapshot.ts
// and compared with its hash in a test. Its licence is in models.LICENSE.

import type { Effort } from "../types.ts";
import listing from "./models.json" with { type: "json" };

export interface ModelFacts {
  name: string;
  /** Tokens of prompt and answer together. */
  context: number;
  /** The least reliable field of the listing: hosts often give the whole window. */
  output: number;
  /** An ability that is missing here is one the listing does not claim. */
  tools?: true;
  schema?: true;
  temperature?: true;
  efforts?: readonly Effort[];
  /** US dollars per million tokens, prompt and answer. */
  price?: readonly [input: string, output: string];
  /** The package other programs reach this model with, where it differs from that of its service. It tells the protocol. */
  by?: string;
}

export const snapshotOrigin = { ...listing.from, sha256: "e40abae015a735c8064fffea20e291bfd0ee1f2852464a4d85c194feb11b1ea5" };

const SERVICES = listing.services as unknown as Readonly<Record<string, Readonly<Record<string, ModelFacts>>>>;

export function modelsOf(service: string): Readonly<Record<string, ModelFacts>> {
  return Object.hasOwn(SERVICES, service) ? SERVICES[service]! : {};
}

/** By the name as the service writes it, or else in any case of letters: the listing does not always keep it. */
export function factsOf(service: string, model: string): ModelFacts | undefined {
  const models = modelsOf(service);
  if (Object.hasOwn(models, model)) return models[model];
  const wanted = model.toLowerCase();
  const found = Object.keys(models).filter((name) => name.toLowerCase() === wanted);
  return found.length === 1 ? models[found[0]!] : undefined;
}
