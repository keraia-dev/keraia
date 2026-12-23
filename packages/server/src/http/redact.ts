// SPDX-License-Identifier: AGPL-3.0-only

import { SERVICES, destinationOf } from "@keraia/providers";
import type { ProjectConfig } from "@keraia/schema";
import type { Log } from "../ports/index.ts";

/** Replaces each private value by `[redacted]`. */
export type Redact = (text: string) => string;

const SHORTEST = 4;
/**
 * What the providers read if the settings name no variable, for every service of the catalogue, whether it is in use or not. The names are no
 * secret, only the values. A variable with the sign-in of a client is not here: nobody in Keraia reads one, not even to hide it (AGENT-29).
 */
const DEFAULT_KEYS = SERVICES.flatMap(({ keyVariable }) => keyVariable ?? []);

/**
 * Hides the private values of a configuration in text that somebody else wrote and that may repeat them: errors of
 * providers and registries, and the log. A value is found as it is, percent-encoded, and inside of base64, which is how
 * a password travels in a header.
 *
 * Not for messages, files of `work/`, snapshots or output of commands: there it would change what a person wrote and the
 * identity of sources (WORK-18).
 */
export function redactorOf({ models, sources, web }: ProjectConfig, env: Readonly<Record<string, string | undefined>>): Redact {
  const variables = [...Object.values(models).map(({ api_key_env }) => api_key_env), sources.openalex_api_key_env, sources.s2_api_key_env, web.brave_api_key_env];
  const values = [
    ...[...Object.values(models).map(({ base_url }) => base_url), web.searxng_url].flatMap(partsOf), ...Object.values(models).map(({ alias }) => alias),
    ...variables, ...[...variables, ...Object.values(models).map((model) => destinationOf(model).variable), ...DEFAULT_KEYS].map((name) => name && env[name]),
    sources.contact_email, sources.zotero.collection, ...sources.library.filter((folder) => /^[/~]/.test(folder)),
  ].filter((value) => value !== undefined && value.length >= SHORTEST) as string[];
  const forms = [...new Set(values.flatMap((value) => [value, encodeURIComponent(value), ...base64Of(value)]))].sort((a, b) => b.length - a.length);
  if (forms.length === 0) return (text) => text;
  const pattern = new RegExp(forms.map((form) => form.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")).join("|"), "gi");
  return (text) => text.replace(pattern, "[redacted]");
}

/** The address of a service, and what an error may show of it when it leaves out the rest. */
function partsOf(address: string | undefined): (string | undefined)[] {
  if (!address || !URL.canParse(address)) return [address];
  const { hostname, username, password, pathname } = new URL(address);
  const [user, secret] = [decoded(username), decoded(password)];
  const isLocal = /^(localhost|127\..*|\[::1\])$/.test(hostname);
  return [address, isLocal ? undefined : hostname, user, secret, username, password, `${user}:${secret}`.replace(/^:$/, ""), /^\/(v\d+\/?)?$/.test(pathname) ? undefined : pathname];
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** What stays the same of a value in base64, whatever stands before and after it. */
function base64Of(value: string): string[] {
  return [0, 1, 2].flatMap((before) => {
    const bytes = Buffer.concat([Buffer.alloc(before), Buffer.from(value)]);
    const same = bytes.toString("base64").slice(Math.ceil((before * 8) / 6), Math.floor((bytes.length * 8) / 6));
    return same.length < 2 * SHORTEST ? [] : [same, same.replaceAll("+", "-").replaceAll("/", "_")];
  });
}

/** For values that got into an entry although an entry has none (`Log`). */
export const redacted = (log: Log, redact: Redact): Log => ({
  write: (level, code, facts) => { log.write(level, code, facts && Object.fromEntries(Object.entries(facts).map(([name, value]) => [name, typeof value === "string" ? redact(value) : value]))); },
});
