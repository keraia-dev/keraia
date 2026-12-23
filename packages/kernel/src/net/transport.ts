// SPDX-License-Identifier: AGPL-3.0-only

import { lookup } from "node:dns/promises";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { hostOf } from "./url.ts";

export interface TransportRequest {
  url: URL;
  /** The address that passed the guard. The transport must connect to it and must not resolve the host again. */
  address: string;
  /** Lower-case names. */
  headers: Readonly<Record<string, string>>;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  /** Lower-case names. */
  headers: Readonly<Record<string, string>>;
  body: AsyncIterable<Uint8Array>;
}

/** One GET without redirects, retries, cookies or decompression. Tests and cassettes replace it. */
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

/** `ca` replaces the trusted roots; tests need it to have a server certificate that verifies. */
export function createHttpTransport(options: { ca?: string } = {}): Transport {
  return ({ url, address, headers, signal }) => new Promise((resolve, reject) => {
    const secure = url.protocol === "https:";
    const host = hostOf(url);
    const request = (secure ? httpsRequest : httpRequest)({
      method: "GET",
      host: address,
      port: url.port || (secure ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers: { ...headers, host: url.host },
      // The certificate is checked against the name in the URL although we connect by address.
      ...(secure && isIP(host) === 0 && { servername: host }),
      ...(options.ca !== undefined && { ca: options.ca }),
      // Set explicitly, because NODE_TLS_REJECT_UNAUTHORIZED only changes the default.
      rejectUnauthorized: true,
      // No pooling: a reused socket could belong to an address checked for another request.
      agent: false,
      signal,
    }, (response: IncomingMessage) => {
      // Errors reach the consumer through the iterator; without a listener an abort would crash the process.
      response.on("error", () => {});
      const flat = Object.entries(response.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : value ?? ""]);
      resolve({ status: response.statusCode ?? 0, headers: Object.fromEntries(flat) as Record<string, string>, body: response });
    });
    request.on("error", reject);
    request.end();
  });
}

/** IPv4 first: a network with broken IPv6 is common, one without IPv4 answers only with IPv6. */
export async function resolveHost(host: string): Promise<string[]> {
  const found = await lookup(host, { all: true, order: "ipv4first" });
  return found.map(({ address }) => address);
}
