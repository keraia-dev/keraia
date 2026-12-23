// SPDX-License-Identifier: AGPL-3.0-only
import type { Net, NetOptions, TransportRequest, TransportResponse } from "../../src/net/index.ts";
import { createNet } from "../../src/net/index.ts";
import { BlobStore } from "../../src/core/index.ts";
import { join } from "node:path";
import { tempDir } from "./env.ts";

export interface Reply { status?: number; headers?: Record<string, string>; body?: string | Uint8Array | AsyncIterable<Uint8Array> }
type Handler = Reply | ((request: TransportRequest) => Reply | Promise<Reply>);

/** A scripted internet: URL → reply. Time only moves when somebody waits. */
export class FakeWeb {
  readonly requests: TransportRequest[] = [];
  /** When each request was sent. */
  readonly times: number[] = [];
  readonly sleeps: number[] = [];
  readonly dns = new Map<string, string[]>();
  readonly lookups: string[] = [];
  readonly dir = tempDir();
  readonly blobs = new BlobStore(join(this.dir, "blobs"));
  readonly routes: Record<string, Handler>;
  time = Date.UTC(2026, 11, 3, 10, 0, 0);

  constructor(routes: Record<string, Handler> = {}) { this.routes = routes; }

  net(options: Partial<NetOptions> = {}): Net {
    return createNet({
      blobs: this.blobs,
      cacheDir: join(this.dir, "cache"),
      now: () => this.time,
      sleep: async (ms) => { this.sleeps.push(ms); this.time += ms; },
      resolve: async (host) => {
        this.lookups.push(host);
        const found = this.dns.get(host) ?? ["93.184.215.14"];
        if (found.length === 0) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
        return found;
      },
      transport: (request) => this.#answer(request),
      ...options,
    });
  }

  async #answer(request: TransportRequest): Promise<TransportResponse> {
    this.requests.push(request);
    this.times.push(this.time);
    const handler = this.routes[request.url.href] ?? { status: 404, body: "no such route" };
    const { status = 200, headers = {}, body = "" } = typeof handler === "function" ? await handler(request) : handler;
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
    return { status, headers, body: bytes instanceof Uint8Array ? once(bytes) : bytes };
  }
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> { yield bytes; }
