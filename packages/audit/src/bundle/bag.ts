// SPDX-License-Identifier: AGPL-3.0-only

// The tag files of the bag (docs/bundle-format.md, section 3).

import type { BundleHead, Sha256 } from "@keraia/schema";
import { sha256 } from "@keraia/kernel/core";
import { byName } from "./archive.ts";
import { type ChainItem, fullEvents } from "./refs.ts";

/** A file from the root of the bag. */
export interface BagFile { readonly path: string; readonly bytes: number; readonly sha256: Sha256 }
export interface BagInfo { readonly version: string; readonly date: string; readonly identifier: Sha256 }

export const TAG_FILES = ["bag-info.txt", "bagit.txt", "manifest-sha256.txt", "tagmanifest-sha256.txt"] as const;

export const BAGIT = "BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n";

export const bagInfo = ({ version, date, identifier }: BagInfo, payload: readonly BagFile[]): string =>
  `Bag-Software-Agent: keraia-kernel/${version}\nBagging-Date: ${date}\nExternal-Identifier: ${identifier}\nPayload-Oxum: ${payload.reduce((sum, { bytes }) => sum + bytes, 0)}.${payload.length}\n`;

export const manifest = (files: readonly BagFile[]): string => files.toSorted(byName).map(({ path, sha256 }) => `${sha256.slice(7)}  ${path}\n`).join("");

export const bagFile = (path: string, content: string | Uint8Array): BagFile => ({ path, bytes: Buffer.byteLength(content), sha256: sha256(content) });

/**
 * What `bag-info.txt` takes from the chain. The day is that of the last full event: the time of a stub is hidden. `null` if
 * no event says which kernel wrote it.
 */
export function bagInfoOf(items: readonly ChainItem[], head: BundleHead): BagInfo | null {
  const events = fullEvents(items);
  const writer = events.findLast(({ actor }) => actor.kind === "kernel")?.actor;
  if (writer?.kind !== "kernel") return null;
  return { version: writer.version, date: events.at(-1)!.ts.slice(0, 10), identifier: head.profile === "check-bib" ? head.bibliography.file : head.document.hash };
}

/** The four tag files for a payload, by name. The digest of a bundle is the hash of the last one. */
export function tagFiles(info: BagInfo, payload: readonly BagFile[]): Map<(typeof TAG_FILES)[number], string> {
  const tags = new Map<(typeof TAG_FILES)[number], string>([["bag-info.txt", bagInfo(info, payload)], ["bagit.txt", BAGIT], ["manifest-sha256.txt", manifest(payload)]]);
  return tags.set("tagmanifest-sha256.txt", manifest([...tags].map(([name, text]) => bagFile(name, text))));
}
