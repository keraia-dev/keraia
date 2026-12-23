// SPDX-License-Identifier: AGPL-3.0-only

// Reading an archive or a folder that comes from anywhere (docs/bundle-format.md, 2 and 12). Nothing in it is believed:
// sizes are compared with the size of the file before anything is allocated, an archive has to be byte for byte the one
// that the exporter would make of its entries, and no link is followed. Each byte is read once and hashed on the way;
// what later steps need stays in memory up to a bound, and what has to be read again is hashed again.

import { type Hash, createHash } from "node:crypto";
import { type Stats, closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { DERIVED_FILES, type Sha256 } from "@keraia/schema";
import { CENTRAL, CENTRAL_BYTES, END, END_BYTES, LOCAL_BYTES, TOP, centralHeader, endRecord, localHeader } from "../bundle/archive.ts";
import { TAG_FILES } from "../bundle/bag.ts";
import { CRATE_PATH, DOCUMENT_PATH, EVENTS_PATH, EXCLUDED_PATH, HEAD_PATH, REPORT_PATH } from "../bundle/files.ts";
import { LIMITS, type Pace } from "../bundle/limits.ts";
import { sha256 } from "@keraia/kernel/core";
import type { Findings } from "./findings.ts";

/** A file of the bundle, from the root of the bag. */
export interface Entry { readonly path: string; readonly bytes: number; /** In an archive: where the content begins, and what its headers say. */ readonly at: number; readonly crc: number }

const PIECE = 1024 * 1024;
/** How much of the texts stays in memory. A bundle can be larger than that, and a computer smaller. */
const MOST_HELD = 512 * PIECE;
/** Neither a link nor a pipe that somebody put there in the meantime is opened. */
const PLAIN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export class Container {
  readonly kind: "archive" | "folder";
  /** By path. Of two with one name, which is an error, the first. */
  readonly entries = new Map<string, Entry>();
  /** What was read of each file; empty before `readAll`, and if the archive has another form. */
  readonly read = new Map<string, { bytes: number; sha256: Sha256 }>();
  /** Hash and size of the archive. */
  archive: { sha256: Sha256; bytes: number } | undefined;
  readonly #path: string;
  readonly #findings: Findings;
  readonly #held = new Map<string, Uint8Array>();
  #heldBytes = 0;
  /** An open archive. */
  readonly #fd: number;
  readonly #size: number;
  #top = "";
  #order: Entry[] = [];
  /** Whether all files are known, so that something can be said about their names. */
  #isListed = false;
  /** Central directory and end record. */
  #tail: Uint8Array = new Uint8Array();

  /** Throws only if the file cannot be opened or read, which is no verdict about a bundle. */
  constructor(path: string, findings: Findings) {
    this.#path = path;
    this.#findings = findings;
    this.#fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stats = fstatSync(this.#fd);
    this.#size = stats.size;
    this.kind = stats.isDirectory() ? "folder" : "archive";
    if (!stats.isDirectory() && !stats.isFile()) { this.close(); throw new Error("this is neither a file nor a folder"); }
  }

  close(): void { closeSync(this.#fd); }

  // ---- which files there are ----

  /** Finds the files and judges their names. Nothing but the directory is read. */
  async list(pace: Pace): Promise<void> {
    if (this.kind === "archive") await this.#directory(pace);
    else await this.#walk(pace);
    if (!this.#isListed) return;
    checkNames(this.#order.map(({ path }) => path), this.#findings);
    for (const { path, bytes } of this.#order) if (bytes > mostOf(path)) this.#findings.add("container", "limit_exceeded", { path, detail: `${bytes} bytes` });
  }

  async #directory(pace: Pace): Promise<void> {
    const add = (code: "not_an_archive" | "not_canonical" | "limit_exceeded", detail: string) => this.#findings.add("container", code, { detail });
    if (this.#size > LIMITS.archive) return add("limit_exceeded", `the archive has ${this.#size} bytes`);
    // The comment behind an end record has at most 65,535 bytes.
    const from = Math.max(0, this.#size - END_BYTES - 0xffff);
    const last = this.#pread(from, this.#size - from);
    let at = last.length - END_BYTES;
    while (at >= 0 && last.readUInt32LE(at) !== END) at--;
    if (at < 0) return add("not_an_archive", "there is no end record: this is no ZIP file, or its end is missing");
    const [count, size, offset] = [last.readUInt16LE(at + 10), last.readUInt32LE(at + 12), last.readUInt32LE(at + 16)];
    if (offset + size > from + at) return add("not_an_archive", "the central directory would lie outside of the file");
    const directory = this.#pread(offset, size);

    const headers: Buffer[] = [];
    let next = 0;
    while (next < size) {
      if (next + CENTRAL_BYTES > size || directory.readUInt32LE(next) !== CENTRAL) return add("not_an_archive", "there is no central directory where the end record says");
      const [crc, stored, bytes] = [16, 20, 24].map((field) => directory.readUInt32LE(next + field)) as [number, number, number];
      const [name, extra, comment] = [28, 30, 32].map((field) => directory.readUInt16LE(next + field)) as [number, number, number];
      const start = directory.readUInt32LE(next + 42);
      const end = next + CENTRAL_BYTES + name;
      if (end > size || start + LOCAL_BYTES + name + stored > offset) return add("not_an_archive", "an entry would lie outside of the file");
      this.#order.push({ path: directory.toString("latin1", next + CENTRAL_BYTES, end), bytes, at: start + LOCAL_BYTES + name, crc });
      headers.push(directory.subarray(next, end + extra + comment));
      next = end + extra + comment;
      if (this.#order.length > LIMITS.files) return add("limit_exceeded", `more than ${LIMITS.files} files`);
      await pace.step();
    }
    if (this.#order.length === 0) return add("not_an_archive", "the archive is empty");

    this.#isListed = true;
    // One top folder for all; its name is not that of the file.
    this.#top = this.#order[0]!.path.split("/")[0]!;
    if (!TOP.test(this.#top)) this.#findings.add("container", "unsafe_name", { detail: `the top folder has the name ${JSON.stringify(this.#top)}` });
    let [place, before, isCanonical] = [0, "", true];
    for (const [i, entry] of this.#order.entries()) {
      const name = entry.path;
      if (entry.at !== place + LOCAL_BYTES + name.length || name < before || !centralHeader({ ...entry, name }, place).equals(headers[i]!)) isCanonical = false;
      [place, before] = [entry.at + entry.bytes, name];
      // What does not stand below the top folder keeps its name, and that is no name of the format.
      this.#order[i] = { ...entry, path: name.startsWith(`${this.#top}/`) ? name.slice(this.#top.length + 1) : `/${name}` };
      if (!this.entries.has(this.#order[i]!.path)) this.entries.set(this.#order[i]!.path, this.#order[i]!);
    }
    const end = endRecord(this.#order.length, size, offset);
    if (!isCanonical || place !== offset || count !== this.#order.length || offset + size + END_BYTES !== this.#size || !end.equals(last.subarray(at))) add("not_canonical", "the archive is not the one that the format makes of its files");
    else this.#tail = Buffer.concat([directory, end]);
  }

  async #walk(pace: Pace): Promise<void> {
    const open = [""];
    for (const folder of open) {
      const listing = opendirSync(join(this.#path, folder));
      try {
        for (let item = listing.readSync(); item; item = listing.readSync()) {
          const path = folder === "" ? item.name : `${folder}/${item.name}`;
          if (this.#order.length + open.length > 2 * LIMITS.files) { this.#findings.add("container", "limit_exceeded", { detail: `more than ${LIMITS.files} files` }); return; }
          const stats = lstatSync(join(this.#path, path), { throwIfNoEntry: false });
          if (!stats || (!stats.isFile() && !stats.isDirectory())) this.#findings.add("container", "special_file", { path, detail: "not a plain file" });
          else if (stats.isFile()) this.#order.push({ path, bytes: stats.size, at: 0, crc: 0 });
          else if (Buffer.byteLength(path) > LIMITS.name) this.#findings.add("container", "unsafe_name", { path: path.slice(0, LIMITS.name), detail: "longer than a name may be" });
          else open.push(path);
          await pace.step();
        }
      } finally {
        listing.closeSync();
      }
    }
    if (this.#order.length > LIMITS.files) this.#findings.add("container", "limit_exceeded", { detail: `more than ${LIMITS.files} files` });
    this.#isListed = true;
    this.#order.sort((a, b) => (a.path < b.path ? -1 : 1));
    for (const entry of this.#order) this.entries.set(entry.path, entry);
  }

  // ---- what is in them ----

  /** Reads a small file before all others and keeps it. `undefined` if it is not there, or too large. */
  first(path: string): Uint8Array | undefined {
    const entry = this.entries.get(path);
    // A size that is a lie is found with the headers. Here it must only not lead out of the file.
    if (!entry || entry.bytes > mostOf(path) || (this.kind === "archive" && entry.at + entry.bytes > this.#size)) return undefined;
    const bytes = this.#content(entry);
    if (this.kind === "archive" && crc32(bytes) !== entry.crc) return undefined;
    this.#held.set(path, bytes);
    return bytes;
  }

  /** Reads everything that has not been read. The files in `wanted` stay in memory as long as there is room. */
  async readAll(wanted: ReadonlySet<string>, pace: Pace, onProgress: (done: number, total: number) => void): Promise<void> {
    if (this.kind === "folder") {
      const total = this.#order.reduce((sum, { bytes }) => sum + bytes, 0);
      let done = 0;
      for (const entry of this.#order) {
        await this.#take(entry, wanted.has(entry.path), pace, () => {});
        onProgress(done += entry.bytes, total);
      }
      return;
    }
    // Whatever is larger than a bundle can be is none, and nobody has to wait for its hash.
    if (this.#size > LIMITS.archive) return;
    const archive = createHash("sha256");
    let isWhole = this.#tail.length > 0;
    let done = 0;
    for (const entry of isWhole ? this.#order : []) {
      const start = entry.at - LOCAL_BYTES - this.#top.length - 1 - entry.path.length;
      const header = this.#pread(start, entry.at - start);
      archive.update(header);
      if (!header.equals(localHeader({ ...entry, name: `${this.#top}/${entry.path}` }))) { isWhole = false; done = entry.at; break; }
      const crc = await this.#take(entry, wanted.has(entry.path), pace, (piece) => archive.update(piece));
      done = entry.at + entry.bytes;
      if (crc !== entry.crc) { isWhole = false; break; }
      onProgress(done, this.#size);
    }
    if (isWhole) archive.update(this.#tail);
    else {
      if (this.#tail.length > 0) this.#findings.add("container", "not_canonical", { detail: "a file differs from what the directory of the archive says" });
      this.read.clear();
      for (let at = done; at < this.#size; at += PIECE) { archive.update(this.#pread(at, Math.min(PIECE, this.#size - at))); await pace.step(); }
    }
    this.archive = { sha256: `sha256:${archive.digest("hex")}`, bytes: this.#size };
    onProgress(this.#size, this.#size);
  }

  /** The bytes of a file. One that was not kept is read and hashed again: a folder may change while somebody reads it. */
  content(path: string): Uint8Array {
    const held = this.#held.get(path);
    if (held) return held;
    const [entry, known] = [this.entries.get(path), this.read.get(path)];
    if (!entry || !known) throw new Error(`${path} is not in the bundle`);
    const bytes = this.#content(entry);
    if (sha256(bytes) !== known.sha256) throw changed(path);
    return bytes;
  }

  async #take(entry: Entry, isWanted: boolean, pace: Pace, also: (piece: Uint8Array) => void): Promise<number> {
    const { path, bytes } = entry;
    const early = this.entries.get(path) === entry ? this.#held.get(path) : undefined;
    const hash = createHash("sha256");
    const lines = path.endsWith(".jsonl") && path !== `data/${EVENTS_PATH}` ? new LineLengths() : undefined;
    const kept: Uint8Array[] = [];
    const isKept = isWanted && !early && this.#heldBytes + bytes <= MOST_HELD && bytes <= LIMITS.parsed;
    let crc = 0;
    let length = 0;
    const take = (piece: Uint8Array) => { hash.update(piece); also(piece); crc = crc32(piece, crc); lines?.add(piece); length += piece.length; if (isKept) kept.push(piece); };
    if (early) take(early);
    else if (this.kind === "archive") for (let done = 0; done < bytes; done += PIECE) { take(this.#pread(entry.at + done, Math.min(PIECE, bytes - done))); await pace.step(); }
    else await this.#eachPiece(path, take, pace);
    if (lines?.isTooLong) this.#findings.add("container", "limit_exceeded", { path, detail: "a line is longer than 8 MiB" });
    if (isKept) { this.#held.set(path, kept.length === 1 ? kept[0]! : Buffer.concat(kept)); this.#heldBytes += length; }
    this.read.set(path, { bytes: length, sha256: digest(hash) });
    return crc;
  }

  #content({ path, at, bytes }: Entry): Uint8Array {
    if (this.kind === "archive") return this.#pread(at, bytes);
    return this.#withFile(path, (fd, { size }) => readFully(fd, 0, Math.min(size, bytes)));
  }

  async #eachPiece(path: string, take: (piece: Uint8Array) => void, pace: Pace): Promise<void> {
    const fd = this.#open(path);
    try {
      for (let at = 0; ; at += PIECE) {
        const piece = readFully(fd, at, PIECE);
        if (piece.length > 0) take(piece);
        if (piece.length < PIECE) return;
        await pace.step();
      }
    } finally {
      closeSync(fd);
    }
  }

  #open(path: string): number {
    const fd = openSync(join(this.#path, path), PLAIN);
    if (fstatSync(fd).isFile()) return fd;
    closeSync(fd);
    throw changed(path);
  }
  #withFile<T>(path: string, use: (fd: number, stats: Stats) => T): T {
    const fd = this.#open(path);
    try { return use(fd, fstatSync(fd)); } finally { closeSync(fd); }
  }

  /** Exactly these bytes of the archive. Its size was looked up before, so a shorter answer means that somebody cut it meanwhile. */
  #pread(from: number, length: number): Buffer {
    const bytes = readFully(this.#fd, from, length);
    if (bytes.length !== length) throw changed(this.#path);
    return bytes;
  }
}

/** Somebody changed the bundle while it was read. That is a trouble with the disk, as `syscall` says, and no verdict. */
const changed = (path: string): Error => Object.assign(new Error(`${path} was changed while it was read`), { syscall: "read" });

const digest = (hash: Hash): Sha256 => `sha256:${hash.digest("hex")}`;

function readFully(fd: number, from: number, length: number): Buffer {
  const bytes = Buffer.allocUnsafeSlow(length);
  let done = 0;
  for (let count = -1; count !== 0 && done < length; done += count) count = readSync(fd, bytes, done, length - done, from + done);
  return bytes.subarray(0, done);
}

/** Section 12. Everything that is not named there only has to fit into the archive. */
function mostOf(path: string): number {
  if (path === `data/${EVENTS_PATH}`) return LIMITS.ledger;
  if (path === `data/${REPORT_PATH}`) return LIMITS.report;
  return path.endsWith(".json") || (TAG_FILES as readonly string[]).includes(path) ? LIMITS.parsed : LIMITS.archive;
}

class LineLengths {
  isTooLong = false;
  #length = 0;
  add(piece: Uint8Array): void {
    for (let at = 0; ;) {
      const end = piece.indexOf(0x0a, at);
      this.#length += (end < 0 ? piece.length : end) - at;
      if (this.#length > LIMITS.line) this.isTooLong = true;
      if (end < 0) return;
      [this.#length, at] = [0, end + 1];
    }
  }
}

/** Whether arrays and objects are nested deeper than allowed. Looked up before a parser sees the bytes, because some parsers run out of stack. `ifJson`: an answer can be XML as well. */
export function isTooDeep(bytes: Uint8Array, ifJson = false): boolean {
  if (ifJson && !/^\s*[[{]/.test(Buffer.from(bytes.subarray(0, 100)).toString("latin1"))) return false;
  let [depth, isText] = [0, false];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (isText) {
      if (byte === 0x5c) i++;
      else if (byte === 0x22) isText = false;
    } else if (byte === 0x22) isText = true;
    else if (byte === 0x7b || byte === 0x5b) { if (++depth > LIMITS.depth) return true; }
    else if (byte === 0x7d || byte === 0x5d) depth--;
  }
  return false;
}

const REQUIRED = [...TAG_FILES, ...[EVENTS_PATH, HEAD_PATH, REPORT_PATH, CRATE_PATH].map((name) => `data/${name}`)];
const KNOWN: ReadonlySet<string> = new Set([...REQUIRED, ...[...Object.keys(DERIVED_FILES), EXCLUDED_PATH, "document/ir.json", "document/build-report.json"].map((name) => `data/${name}`)]);
const BLOB = /^data\/blobs\/sha256\/[0-9a-f]{2}\/[0-9a-f]{62}$/;
const isKnown = (path: string): boolean => KNOWN.has(path) || BLOB.test(path) || (path.startsWith("data/document/") && DOCUMENT_PATH.test(path.slice("data/document/".length)));

const isSafe = (path: string): boolean => path.length <= LIMITS.name && path.split("/").every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== "." && part !== "..");

function checkNames(paths: readonly string[], findings: Findings): void {
  const [seen, folders] = [new Set<string>(), new Set<string>()];
  for (const path of paths) {
    if (!isSafe(path)) { findings.add("container", "unsafe_name", { path }); continue; }
    const name = path.toLowerCase();
    const parts = name.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"));
    if (seen.has(name) || folders.has(name) || parts.some((folder) => seen.has(folder))) findings.add("container", "duplicate_name", { path });
    else if (!isKnown(path)) findings.add("container", "unknown_file", { path });
    seen.add(name);
    for (const folder of parts) folders.add(folder);
  }
  const there = new Set(paths);
  for (const path of REQUIRED) if (!there.has(path)) findings.add("container", "missing_file", { path });
}

/** The hash that the name of a blob states. */
export const hashOfPath = (path: string): Sha256 | undefined => (BLOB.test(path) ? `sha256:${path.slice("data/blobs/sha256/".length).replace("/", "")}` : undefined);
