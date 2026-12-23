// SPDX-License-Identifier: AGPL-3.0-only

// The only way the SDKs reach the network. They add platform headers and read more from the
// environment than a key (`ANTHROPIC_CUSTOM_HEADERS`, `OPENAI_CUSTOM_HEADERS`), so what leaves is a
// fixed list. Redirects are refused: `x-api-key` would follow one to another host.

import { Failure } from "./failure.ts";
import { USER_AGENT } from "./version.ts";

const SENT = ["accept", "content-type", "anthropic-version", "anthropic-beta"];

/** More than any protocol needs to send one token, and room for the rest of a response. */
const BYTES_PER_TOKEN = 1_024;
const BYTES_BESIDES = 2 ** 20;
/** The most that is read of any response. */
export const MAX_RESPONSE_BYTES = 2 ** 24;

/** By the address alone, as the URL parser spells it. A name that only leads here may lead elsewhere tomorrow. */
export const isThisComputer = ({ hostname }: URL): boolean => /^((.+\.)?localhost\.?|127(\.\d+){3}|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/.test(hostname);

/** `alive` is called for every part of a body, also for what the SDKs swallow, such as pings and comments. Not for the headers: some servers send them before they read the prompt. */
export function plainFetch(auth: Record<string, string>, maxOutput: number, alive: (bytes: Uint8Array) => void): (url: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const given = new Headers(init?.headers);
    const headers = new Headers({ "user-agent": USER_AGENT, ...auth });
    for (const name of SENT) {
      const value = given.get(name);
      if (value !== null) headers.set(name, value);
    }
    // Bun gives up on a silent connection after some minutes unless it is told not to. Our own limit is the only one (stream.ts).
    // It also sends what is for this computer through a proxy, and a prompt for a local model would leave it.
    const direct = isThisComputer(new URL(url instanceof Request ? url.url : url)) && { proxy: false };
    const response = await fetch(url, { ...init, headers, redirect: "error", timeout: false, ...direct } as RequestInit);
    let left = Math.min(maxOutput * BYTES_PER_TOKEN + BYTES_BESIDES, MAX_RESPONSE_BYTES);
    const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        alive(bytes);
        left -= bytes.byteLength;
        if (left < 0) controller.error(new Failure("timeout", "the response goes on far beyond the output limit"));
        else controller.enqueue(bytes);
      },
    }));
    return new Response(body ?? null, response);
  };
}

/** Our own limits end a silent response (stream.ts); the SDKs' limits must not come first. The longest a timer can wait. */
export const SDK_TIMEOUT_MS = 2 ** 31 - 1;
