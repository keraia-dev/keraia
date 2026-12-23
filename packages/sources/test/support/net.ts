// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { BlobStore, systemRuntime } from "@keraia/kernel/core";
import { type Net, type NetOptions, createNet } from "@keraia/kernel/net";

export interface Reply { status?: number; type?: string; body?: string | Uint8Array; location?: string; headers?: Record<string, string> }

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "keraia-sources-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The kernel's real network layer over servers that exist only here. Time passes only when somebody waits. */
export class FakeWeb {
  readonly requests: { url: string; at: number; headers: Readonly<Record<string, string>> }[] = [];
  readonly blobs: BlobStore;
  readonly net: Net;
  readonly #answer: (url: string) => Reply | undefined;
  time = Date.UTC(2026, 11, 23, 10, 0, 0);

  constructor(answer: (url: string) => Reply | undefined, options: Partial<NetOptions> = {}) {
    this.#answer = answer;
    // What is written here need not survive a power loss, and waiting for the disk is most of the time a test takes.
    this.blobs = new BlobStore(join(tempDir(), "blobs"), { ...systemRuntime, sync: () => undefined });
    this.net = createNet({
      blobs: this.blobs, now: this.now, sleep: this.sleep, resolve: async () => ["93.184.215.14"],
      transport: async ({ url, headers }) => {
        this.requests.push({ url: url.href, at: this.time, headers });
        const { status = 200, type = "application/json", body = "", location, headers: extra } = this.#answer(url.href) ?? { status: 503, type: "text/html", body: "<html>no such server</html>" };
        const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
        return { status: location === undefined ? status : 302, headers: { "content-type": type, ...(location !== undefined && { location }), ...extra }, body: once(bytes) };
      },
      ...options,
    });
  }

  readonly now = (): number => this.time;
  readonly sleep = async (ms: number): Promise<void> => { this.time += ms; };
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> { yield bytes; }
