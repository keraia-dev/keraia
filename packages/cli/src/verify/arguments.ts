// SPDX-License-Identifier: AGPL-3.0-only

import { parseArgs } from "node:util";

export interface Options {
  bundle: string;
  json: boolean;
  online: boolean;
  input?: string;
  copies: string[];
}

export const USAGE = `usage: keraia-kernel verify <bundle> [options]

Checks an audit bundle: computes again what can be computed from it, and says what that proves and what it does not.
<bundle> is the archive or the folder that it was unpacked into. Works without a network and without a model, trusts
nothing that the bundle says about itself, and changes nothing.

options:
  --json           the whole answer as JSON (schema/entities/VerifyReport.json), one object, also if there is no verdict
  --input <file>   the bibliography or paper that a check of references was about: is it this one, with these entries?
  --copy <path>    your own copy of a source whose text the bundle may not pass on, or a folder with such files;
                   may be given more than once. Files that match nothing are named and not used
  --online         ask the registries again as they are today. Sends the identifiers and titles of the sources to them
  -h, --help       this text

environment: KERAIA_PYTHON         a Python with keraia-workers, which takes the text out of a PDF given with --copy
             KERAIA_CONTACT_EMAIL  is sent to Crossref, DataCite and OpenAlex with --online, if it is set
             OPENALEX_API_KEY      raises the daily limit of OpenAlex with --online

exit codes:  0  passed. The limits of what that means stand in the answer
             1  the bundle contradicts itself or was changed
             2  nothing contradicts, but a part could only be compared with other records
             3  no verdict: the file cannot be read, or comes from a newer version of the format
             4  the check did not take place: wrong arguments
             130 or 143  interrupted
`;

/** What the person has to change about the call; the message is shown as it is. */
export class UsageError extends Error {}

export function parseArguments(args: readonly string[]): Options | "help" {
  const flag = { type: "boolean", default: false } as const;
  const { values, positionals } = (() => {
    try {
      return parseArgs({ args: [...args], allowPositionals: true, options: { json: flag, online: flag, input: { type: "string" }, copy: { type: "string", multiple: true }, help: { ...flag, short: "h" } } });
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
  })();
  if (values.help) return "help";
  const [bundle] = positionals;
  if (positionals.length !== 1 || !bundle) throw new UsageError("name exactly one bundle");
  const { json, online, input, copy: copies = [] } = values;
  if (input === "" || copies.includes("")) throw new UsageError(`${input === "" ? "--input" : "--copy"} needs a path`);
  return { bundle, json, online, copies, ...(input !== undefined && { input }) };
}
