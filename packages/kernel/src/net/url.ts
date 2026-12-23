// SPDX-License-Identifier: AGPL-3.0-only

import { isIP } from "node:net";
import type { FetchReason } from "@keraia/schema";
import { classifyAddress } from "./address.ts";

export interface UrlRules {
  allowHttp: boolean;
  /** Origin of a service the user configured (SearXNG, Zotero): exempt from the scheme, port and address rules. */
  trustedOrigin: string | undefined;
}

/** Names of shadow libraries, matched as whole labels because their top-level domains change all the time (spec 8.4). */
const SHADOW_LIBRARIES = new Set(["sci-hub", "scihub", "libgen", "library-genesis", "librarygenesis", "annas-archive", "z-lib", "z-library", "zlibrary", "singlelogin", "b-ok", "booksc", "bookfi"]);

export const isTrusted = (url: URL, rules: UrlRules): boolean => rules.trustedOrigin !== undefined && url.origin === rules.trustedOrigin;

/** Host as DNS and address checks need it: IPv6 literals without brackets. */
export const hostOf = (url: URL): string => url.hostname.replace(/^\[(.*)\]$/, "$1");

/** What is wrong with a URL before any packet is sent, or `undefined`. Applies to the first URL and to every redirect. */
export function refuseUrl(url: URL, rules: UrlRules): FetchReason | undefined {
  if (url.username !== "" || url.password !== "") return "blocked_url";
  if (isTrusted(url, rules)) return undefined;
  if (url.protocol !== "https:" && !(rules.allowHttp && url.protocol === "http:")) return "blocked_url";
  // The URL parser drops a default port, so any port left is another service on that host.
  if (url.port !== "" || url.hostname === "") return "blocked_url";
  if (url.hostname.split(".").some((label) => SHADOW_LIBRARIES.has(label))) return "blocked_url";
  const host = hostOf(url);
  return isIP(host) !== 0 && classifyAddress(host) !== "public" ? "blocked_address" : undefined;
}

/** Only names that cannot mean anything else: dropping, say, `key` from an arbitrary page URL could change which page it is. */
const PRIVATE_NAMES = new Set(["email", "mailto", "api_key", "api-key", "apikey", "access_token"]);

/**
 * Form of a URL that may be recorded: private parameters are gone, whether the caller or a
 * redirect put them there, and a configured endpoint is masked because its address is private.
 */
export function scrubUrl(url: URL, privateParams: Readonly<Record<string, string>>, rules: UrlRules): { url: string; removed: boolean } {
  const names = new Set([...PRIVATE_NAMES, ...Object.keys(privateParams).map((name) => name.toLowerCase())]);
  const values = new Set(Object.values(privateParams).filter((value) => value !== ""));
  const given = url.search.slice(1).split("&").filter((part) => part !== "");
  const kept = given.filter((part) => {
    const [, name = "", value = ""] = /^([^=]*)=?(.*)$/s.exec(part) ?? [];
    return !names.has(decodeQuery(name).toLowerCase()) && !values.has(decodeQuery(value));
  });
  const origin = isTrusted(url, rules) ? `${url.protocol}//configured-endpoint.invalid` : url.origin;
  return { url: `${origin}${url.pathname}${kept.length > 0 ? `?${kept.join("&")}` : ""}`, removed: kept.length < given.length };
}

function decodeQuery(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return text;
  }
}
