// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The only way out for a stand-in. It decides by the destination and not by the mode of a test: a request leaves the
 * process only for this machine, directly or through a proxy that is on it. A stand-in never talks to a real vendor.
 */
const HERE = /^http:\/\/127\.0\.0\.1:\d+(\/|$)/;

export async function localFetch(address: string, init: RequestInit): Promise<Response> {
  const { HTTPS_PROXY = "", NO_PROXY = "127.0.0.1" } = process.env;
  if (!HERE.test(address) && !(HERE.test(HTTPS_PROXY) && NO_PROXY === "127.0.0.1")) throw new Error(`a stand-in does not leave this machine: ${address}`);
  return fetch(address, init);
}
