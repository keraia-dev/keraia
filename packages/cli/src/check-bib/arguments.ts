// SPDX-License-Identifier: AGPL-3.0-only

import { parseArgs } from "node:util";

export type FailOn = "fail" | "inconclusive" | "never";

export interface Options {
  file: string;
  bundle?: string;
  json: boolean;
  sarif?: string;
  github: boolean;
  failOn: FailOn;
  offline: boolean;
  maxAgeDays: number;
  cache?: string;
  ledger?: string;
}

export const USAGE = `usage: keraia-kernel check-bib <file.bib|file.tex|file.bbl|file.json> [options]

Looks up every reference in Crossref, DataCite, doi.org, arXiv, DBLP and OpenAlex: does the work
exist, are title, authors and year right, was it retracted, is there a published version.
Sends them the DOIs, arXiv IDs, titles and first surnames of the references, and nothing else.
Of a .tex file it reads the parts and bibliographies that the file names, checks the entries that
are cited, and looks for cited keys without an entry.

  --bundle <out.zip>    write an audit bundle, which "keraia-kernel verify" checks without a network
  --json                print the result as JSON (keraia/check-bib@1) instead of text
  --sarif <out.sarif>   write the findings as SARIF 2.1.0 for code scanning
  --github              print annotations for a pull request, too, and write the job summary
  --fail-on <level>     fail: only wrong references end with an error code
                        inconclusive: undecided ones do, too (default); never: nothing does
  --offline             ask nobody and use stored answers only
  --max-age <days>      use stored answers up to this age (default 7); 0 asks everything again
  --cache <folder>      where answers are stored (default $XDG_CACHE_HOME/keraia/check-bib)
  --ledger <folder>     keep the ledger of this check in this new folder

Answers are stored as they arrive. After an interruption the same command asks only for the rest.

environment: KERAIA_CONTACT_EMAIL is sent to Crossref and OpenAlex for their polite pools, if set;
             OPENALEX_API_KEY raises the daily limit of OpenAlex. Neither is ever recorded.

exit codes:  0  every reference passed, or --fail-on tolerates the rest
             1  a reference is wrong or retracted, or a cited key is not defined
             2  nothing is wrong, but something could not be decided
             3  the same, because registries did not answer: run the command again
             4  the check did not take place: wrong arguments, unreadable file, full disk
             130 or 143  interrupted
`;

/** What the person has to change about the call; the message is shown as it is. */
export class UsageError extends Error {}

export function parseArguments(args: readonly string[]): Options | "help" {
  const text = { type: "string" } as const;
  const flag = { type: "boolean", default: false } as const;
  const { values, positionals } = (() => {
    try {
      return parseArgs({
        args: [...args], allowPositionals: true,
        options: { bundle: text, json: flag, sarif: text, github: flag, "fail-on": text, offline: flag, "max-age": text, cache: text, ledger: text, help: { ...flag, short: "h" } },
      });
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
  })();
  if (values.help) return "help";
  const [file] = positionals;
  if (positionals.length !== 1 || !file) throw new UsageError("name exactly one file");
  if (!/\.(?:bib|tex|ltx|bbl|json)$/i.test(file)) throw new UsageError(`${file}: only .bib, .tex, .bbl and CSL .json files can be read`);
  if (values.json && values.github) throw new UsageError("--json and --github both write to standard output");
  const failOn = values["fail-on"] ?? "inconclusive";
  if (failOn !== "fail" && failOn !== "inconclusive" && failOn !== "never") throw new UsageError("--fail-on takes fail, inconclusive or never");
  const age = values["max-age"] ?? "7";
  if (!/^\d{1,4}$/.test(age)) throw new UsageError("--max-age takes a number of days");
  for (const name of ["bundle", "sarif", "cache", "ledger"] as const) if (values[name] === "") throw new UsageError(`--${name} needs a path`);
  const { bundle, sarif, cache, ledger, json, github, offline } = values;
  return { file, json, github, offline, failOn, maxAgeDays: Number(age), ...(bundle && { bundle }), ...(sarif && { sarif }), ...(cache && { cache }), ...(ledger && { ledger }) };
}
