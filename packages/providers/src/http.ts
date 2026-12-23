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

/** `alive` is called for all that arrives, also for what the SDKs swallow, such as pings and comments. */
export function plainFetch(auth: Record<string, string>, maxOutput: number, alive: () => void): (url: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const given = new Headers(init?.headers);
    const headers = new Headers({ "user-agent": USER_AGENT, ...auth });
    for (const name of SENT) {
      const value = given.get(name);
      if (value !== null) headers.set(name, value);
    }
    const response = await fetch(url, { ...init, headers, redirect: "error" });
    alive();
    let left = maxOutput * BYTES_PER_TOKEN + BYTES_BESIDES;
    const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        alive();
        left -= bytes.byteLength;
        if (left < 0) controller.error(new Failure("malformed_output", "the response is far longer than the output limit allows"));
        else controller.enqueue(bytes);
      },
    }));
    return new Response(body ?? null, response);
  };
}

/** Our own idle limit ends a silent response (stream.ts); the SDKs' limits must not come first. */
export const SDK_TIMEOUT_MS = 3_600_000;
