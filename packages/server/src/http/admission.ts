// SPDX-License-Identifier: AGPL-3.0-only

// Who may ask at all, decided from the headers before anything else looks at a request: catalogue 6.5, steps 2 to 6.
// The same rules hold on the socket, because people forward sockets to ports, and there a web page can reach them.

import { createHash, timingSafeEqual } from "node:crypto";
import { refuse } from "../codes.ts";
import { RefusalWithHeaders } from "./answers.ts";

/** What a listener accepts. A request belongs to the listener that took it, whatever its headers say. */
export interface Transport {
  /** Exact values of `Host`. */
  readonly hosts: ReadonlySet<string>;
  /** Web pages that may ask. */
  readonly origins: ReadonlySet<string>;
  /** TCP only: a port does not say who is calling, so whoever calls shows that they can read the runtime folder. */
  readonly token?: string;
}

export const SOCKET: Transport = { hosts: new Set(["localhost"]), origins: new Set() };

export function tcpTransport(port: number, token: string, origins: readonly string[] = []): Transport {
  for (const origin of origins) if (!isOrigin(origin)) throw new Error("an allowed origin has to look like https://example.org, without a path");
  return { hosts: new Set(["127.0.0.1", "[::1]", "localhost"].map((name) => `${name}:${port}`)), origins: new Set(origins), token };
}

/** The form in which browsers send one. This leaves out `null`, which every sandboxed page sends, and patterns, which nobody would match. */
const isOrigin = (text: string): boolean => /^https?:\/\/[^*]+$/.test(text) && URL.canParse(text) && new URL(text).origin === text;

/** The web page that asks, if it is an allowed one. */
export function allowedOrigin(headers: Headers, { origins }: Transport): string | undefined {
  const origin = headers.get("origin");
  return origin !== null && origins.has(origin) ? origin : undefined;
}

/** Throws a refusal, or lets the request pass. The raw `Host` is compared: a URL made from it hides a second header and may not parse. */
export function admit(headers: Headers, transport: Transport): void {
  if (!transport.hosts.has(headers.get("host") ?? "")) throw new RefusalWithHeaders(refuse("bad_host"), { Connection: "close" });
  if (allowedOrigin(headers, transport) === undefined && (headers.has("origin") || (headers.get("sec-fetch-site") ?? "same-origin") !== "same-origin")) throw refuse("origin_refused");
}

/** A step of its own, because the question of a browser whether it may ask cannot carry a token. */
export function checkToken(headers: Headers, { token }: Transport): void {
  if (token !== undefined && !equal(headers.get("authorization") ?? "", `Bearer ${token}`)) throw new RefusalWithHeaders(refuse("token_required"), { "WWW-Authenticate": "Bearer" });
}

/** The time it takes tells nothing about where two texts differ. */
const equal = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));
const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** Answers a browser that asks whether an allowed page may send a request with headers of its own. */
export const isPreflight = (request: Request): boolean => request.method === "OPTIONS" && request.headers.has("access-control-request-method");
export const preflightAnswer = (methods: readonly string[]): Response => new Response(null, {
  status: 204,
  headers: {
    "Access-Control-Allow-Methods": methods.join(", "),
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, If-None-Match, If-Range, Last-Event-ID, Range, X-Keraia-Client, X-Keraia-Seen",
    "Access-Control-Max-Age": "600",
  },
});

export function letRead(response: Response, origin: string): Response {
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Expose-Headers", "Content-Disposition, Content-Range, ETag, Idempotency-Replayed, Keraia-Media-Type, Location, Retry-After");
  response.headers.append("Vary", "Origin");
  return response;
}
