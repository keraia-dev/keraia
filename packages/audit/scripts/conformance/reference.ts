// SPDX-License-Identifier: AGPL-3.0-only

// The parts of docs/bundle-format.md that no module of the kernel computed when the format was written: the archive, the
// bag, the sample and the bounds. They are written from the document alone and serve only to make and to check vectors.

import type { ClaimRef, Sha256 } from "@keraia/schema";
import { hashJson, sha256 } from "../../../kernel/src/core/index.ts";
import { type Files, text } from "./files.ts";

const byPath = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

// ---- section 2: the archive ----

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Fields of two and four bytes, the least significant byte first. */
const little = (...fields: [size: 2 | 4, value: number][]): Uint8Array => Uint8Array.from(fields.flatMap(([size, value]) => Array.from({ length: size }, (_, i) => (value >>> (8 * i)) & 0xff)));
const joined = (parts: readonly Uint8Array[]): Uint8Array => { const out = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };

export function archive(files: Files): Uint8Array {
  const [bodies, index]: Uint8Array[][] = [[], []] as [Uint8Array[], Uint8Array[]];
  let offset = 0;
  for (const [path, content] of [...files].sort(byPath)) {
    const name = text(path);
    const common = little([2, 20], [2, 0], [2, 0], [2, 0], [2, 0x21], [4, crc32(content)], [4, content.length], [4, content.length], [2, name.length], [2, 0]);
    const local = joined([little([4, 0x04034b50]), common, name, content]);
    bodies!.push(local);
    index!.push(joined([little([4, 0x02014b50], [2, 20]), common, little([2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), name]));
    offset += local.length;
  }
  const directory = joined(index!);
  return joined([...bodies!, directory, little([4, 0x06054b50], [2, 0], [2, 0], [2, files.size], [2, files.size], [4, directory.length], [4, offset], [2, 0])]);
}

// ---- section 3: the bag ----

const manifest = (files: Files): Uint8Array => text([...files].sort(byPath).map(([path, content]) => `${sha256(content).slice(7)}  ${path}\n`).join(""));

export interface BagInfo { software: string; date: string; identifier: Sha256 }

/** The payload under `data/` with the files of the bag around it. */
export function bag(payload: Files, { software, date, identifier }: BagInfo): { files: Files; digest: Sha256 } {
  const data: Files = new Map([...payload].map(([path, content]) => [`data/${path}`, content]));
  const bytes = [...data.values()].reduce((sum, { length }) => sum + length, 0);
  const tags: Files = new Map([
    ["bag-info.txt", text(`Bag-Software-Agent: ${software}\nBagging-Date: ${date}\nExternal-Identifier: ${identifier}\nPayload-Oxum: ${bytes}.${data.size}\n`)],
    ["bagit.txt", text("BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n")],
    ["manifest-sha256.txt", manifest(data)],
  ]);
  const last = manifest(tags);
  return { files: new Map([...tags, ["tagmanifest-sha256.txt", last], ...data]), digest: sha256(last) };
}

// ---- section 8.6: the sample ----

/** The size of a first draw is that of the policy; a later one follows the share of the first. */
export const sizeOf = (population: number, sample: number, first?: { population: number; claims: number }): number => Math.max(1, first ? Math.ceil((population * first.claims) / first.population) : sample);

export function draw(seed: Sha256, population: readonly ClaimRef[], size: number): ClaimRef[] {
  const chosen = new Set(population.map((ref) => ({ ref, key: hashJson([seed, ref.claim, ref.version]) })).sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, size).map(({ ref }) => ref));
  return population.filter((ref) => chosen.has(ref));
}

// ---- section 8.7: bounds ----

const STEPS = 10_000;
const decimal = (steps: number): string => `${Math.floor(steps / STEPS)}.${String(steps % STEPS).padStart(4, "0")}`;

/** How likely at most `seen` of `total` are, if each has a chance of `steps`/10,000; as a numerator over 10,000^total. */
function atMost(seen: number, total: number, steps: number): bigint {
  let [sum, ways] = [0n, 1n];
  for (let i = 0; i <= seen; i++) {
    sum += ways * BigInt(steps) ** BigInt(i) * BigInt(STEPS - steps) ** BigInt(total - i);
    ways = (ways * BigInt(total - i)) / BigInt(i + 1);
  }
  return sum;
}
/** Whether that chance is at most one in `tail`. */
const isRare = (seen: number, total: number, steps: number, tail: bigint) => atMost(seen, total, steps) * tail <= BigInt(STEPS) ** BigInt(total);

/** The smallest share, in steps, that `seen` of `total` rule out from above; 10,000 if there is none below. */
function upper(seen: number, total: number, tail: bigint): number {
  if (seen === total) return STEPS;
  let [no, yes] = [0, STEPS];
  while (yes - no > 1) {
    const middle = (no + yes) >> 1;
    if (isRare(seen, total, middle, tail)) yes = middle;
    else no = middle;
  }
  return yes;
}

/** Upper bound of the share of errors with a confidence of 95%. */
export const residual = (errors: number, reviewed: number): string | null => (reviewed === 0 ? null : decimal(upper(errors, reviewed, 20n)));

/** Two-sided interval of 95% for the share of caught probes. */
export const interval = (caught: number, total: number): { low: string; high: string } =>
  (total === 0 ? { low: "0.0000", high: "1.0000" } : { low: decimal(STEPS - upper(total - caught, total, 40n)), high: decimal(upper(caught, total, 40n)) });
