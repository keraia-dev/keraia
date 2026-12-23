// SPDX-License-Identifier: AGPL-3.0-only

// Keraia takes no key, so whatever could be one is refused wherever a name belongs, and is not repeated (SETTINGS-17).

import type { ProjectConfig } from "@keraia/schema";

/** How the vendors of the catalogue let their keys begin, in lower case as opposed to variables, and forms that no name has: a run of 32 letters and digits, a UUID. */
const BEGINNINGS = /^(?:(?:(?:sk|pk|rk|key|xai|csk|nvapi|pplx|glpat)-|(?:sk|gsk|hf|fw|vck|ghp|tgp|r8)_)[-\w.]{8,}|(?:AIza|AKIA|ya29\.|AQ\.|eyJ)[-\w.]{8,}|[Bb]earer\s)/;
const SHAPES = /[A-Za-z0-9]{32,}|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;

export const looksLikeKey = (text: string): boolean => BEGINNINGS.test(text) || SHAPES.test(text);

/** They hold the sign-in of the client of a vendor. That stays between the person and the client. */
const SIGN_INS: ReadonlySet<string> = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"]);

/** Why this is no variable that may hold a key for Keraia, or nothing. */
export function variableProblem(name: string): string | undefined {
  if (SIGN_INS.has(name)) return "names the sign-in of a client, which Keraia does not use";
  if (!/^[A-Z_][A-Z0-9_]{0,127}$/i.test(name) || looksLikeKey(name)) return "is not the name of an environment variable. Keraia never takes a key";
  return undefined;
}

/** Why Keraia does not keep such an address, or nothing. */
export function addressProblem(address: string): string | undefined {
  const url = URL.parse(address);
  if (!url || !/^https?:$/.test(url.protocol)) return "must begin with http:// or https://";
  if (url.username !== "" || url.password !== "" || /[?#]/.test(address)) return "must have no user name, query or fragment, because keys are put there";
  if (url.pathname.split("/").some((part) => BEGINNINGS.test(part))) return "looks as if it contains a key. Keraia never takes a key";
  return undefined;
}

export const modelProblem = (model: string): string | undefined => (looksLikeKey(model) ? "looks like a key. Keraia never takes a key; set it as an environment variable" : undefined);

type Models = ProjectConfig["models"];

/** The same rules for what somebody has written into keraia.toml, by the name of the setting. */
export const problemsIn = (models: Models): { path: string; problem: string }[] => Object.entries(models).flatMap(([name, { model, base_url, api_key_env }]) => {
  const found = { model: modelProblem(model), base_url: base_url === undefined ? undefined : addressProblem(base_url), api_key_env: api_key_env === undefined ? undefined : variableProblem(api_key_env) };
  return Object.entries(found).flatMap(([key, problem]) => (problem === undefined ? [] : [{ path: `models.${name}.${key}`, problem }]));
});
