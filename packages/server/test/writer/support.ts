// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { BlobStore, sha256 } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { BlobRef, Handle, LedgerEvent, Sha256, Ulid } from "@keraia/schema";
import { Desk } from "../../../kernel/test/document/support/desk.ts";
import type { Core, CreateModule } from "../../src/ports/index.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { type Fault, modules } from "./modules.ts";
export { recover } from "./recovery.ts";

/** For tests with several processes or a volume. `setDefaultTimeout` would reach only the first file of a run [measured], and all others would have 5 s. */
export const PATIENT = { timeout: 60_000 };

export const eventsFile = (root: string): string => join(projectPaths(root).ledger, "events.jsonl");
export const headFile = (root: string): string => join(projectPaths(root).ledger, "head");
export const lockFile = (root: string): string => join(projectPaths(root).ledger, "ledger.lock");
export const bytesOf = (root: string): Buffer => readFileSync(eventsFile(root));

/** A folder that goes with the test file. Short, because the path of a socket may have 103 bytes. */
export function scratch(): string {
  const folder = mkdtempSync(join(tmpdir(), "krw-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
/** Every reason to stop writing, from now on. The status itself keeps only the last state, and a server without a project ends. */
export function reasonsOf({ life }: Pick<TestServer, "life">): string[] {
  const reasons: string[] = [];
  life.onChange(({ state, reason }) => { if (state === "read_only") reasons.push(reason!); });
  return reasons;
}

/** Where the socket is after the project was moved. A socket with a long path lies elsewhere and stays. */
export const socketAt = (root: string, socket: string): string => (socket.includes("/.keraia/") ? join(root, socket.slice(socket.indexOf("/.keraia/"))) : socket);

/** The same project in another folder, where nobody has it open. */
export function copyOf(root: string): string {
  const copy = join(scratch(), "p");
  cpSync(root, copy, { recursive: true, filter: (path) => !path.endsWith("server.sock") && !path.endsWith("ledger.lock") });
  return copy;
}

export const inChild = (root: string, fault: Fault = {}, wrap = (command: string[]) => command) =>
  startProcess(root, undefined, ([bun]) => wrap([bun!, join(import.meta.dirname, "child.ts"), root, JSON.stringify(fault)]));

/** A server in this process with the modules of ./modules.ts, and the ports such a module gets. */
export async function withCore(options: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer & { core: Core }> {
  let core: Core | undefined;
  const read: CreateModule = (given) => { core = given; return {}; };
  const server = await startTestServer({ ...options, parts: { ...options.parts, modules: { ...modules, ...options.parts?.modules, read } } });
  return { ...server, core: core! };
}

const TEXT = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, whatever the length of the passages is.";

export interface ManyClaims { readonly root: string; readonly session: Ulid; readonly evidence: Handle; readonly claims: readonly { readonly id: Ulid; readonly handle: Handle }[] }

/** A project whose document has this many paraphrases, all in the section `results` and at version 1. */
export function projectWithClaims(count: number, body = (index: number) => `Dense retrieval wins in case ${index}`): ManyClaims {
  const desk = new Desk();
  const evidence = desk.paper({ text: TEXT, section: "results" })[0]!;
  // The heading is a claim as well, and not one of these.
  const report = desk.write(Array.from({ length: count }, (_, index) => `${body(index)} [[${evidence}]].`).join("\n"));
  desk.project.close();
  return { root: desk.project.paths.root, session: desk.session, evidence, claims: report.lines.slice(-count).map(({ claim, handle }) => ({ id: claim!.claim, handle: handle! })) };
}
export const rejectAll = ({ claims }: ManyClaims, version = 1) => ({ decisions: claims.map(({ id }) => ({ decision: "reject", claim: id, version })) }) as never;

/** Runs a command under a limit for the size of its files, in KiB. The signal is ignored, so that `write` stores less than it was asked to, and then fails. */
export const withFileLimit = (kib: number) => (command: string[]): string[] => ["/bin/bash", "-c", `trap '' XFSZ; ulimit -f ${kib}; exec "$0" "$@"`, ...command];

/** Every blob that events name. */
export function blobsIn(events: readonly LedgerEvent[]): BlobRef[] {
  const found: BlobRef[] = [];
  const walk = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if ("sha256" in value && "class" in value) found.push(value as BlobRef);
    for (const inner of Object.values(value)) walk(inner);
  };
  for (const { data } of events) walk(data);
  return found;
}
/** Fails unless each of them is in the store with the right bytes. Reads the files without the kernel. */
export function assertBlobs(root: string, events: readonly LedgerEvent[], what: string, folder = projectPaths(root).blobs): void {
  const store = new BlobStore(folder);
  for (const { sha256: hash } of blobsIn(events)) {
    const path = store.path(hash as Sha256);
    assert.ok(existsSync(path), `${what}: a blob is missing`);
    assert.equal(sha256(readFileSync(path)), hash, `${what}: a blob has other bytes`);
  }
}

/** What a client sees that begins at the start: the positions of the frames up to `caught_up`, which have to be those of the file. */
export async function assertReplay(root: string, { client }: Pick<TestServer, "client">): Promise<void> {
  const stream = await client.stream();
  await stream.until("caught_up");
  assert.deepEqual(stream.ledger.map(({ data }) => data.id), ledgerOf(root).map(({ id }) => id));
  stream.close();
}
