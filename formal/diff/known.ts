// SPDX-License-Identifier: AGPL-3.0-only

// Rules that the kernel does not keep yet, each found by this comparison. An entry does not excuse a difference:
// it says how the kernel misreads a case, and `compare` asks the model whether that is the whole difference. So
// everything else that goes wrong in the same operation still fails. Remove an entry when the kernel is mended.

export interface Known {
  name: string;
  ops: readonly string[];
  /** What the kernel does, where, and which rule that breaks. */
  what: string;
  /** The case as the kernel takes it; none if the flaw does not concern it. */
  misread(input: any): object[];
}

/** What all answers about an identifier come to, like `resolve` in the model: `{found}`, `{silent}`, `absent`, `missing` or `open`. */
export function resolve(about: any): any {
  const { arxiv, agency, crossref, datacite, csl, history, successor } = about;
  if (arxiv) return datacite === "open" || datacite.found ? datacite : history;
  if (agency === "open" || agency === "missing") return agency;
  const listed = [...(agency.silent || agency === "crossref" ? [crossref] : []), ...(agency.silent || agency === "datacite" ? [datacite] : [])].find((one) => one !== "absent");
  if (listed || agency.silent) return listed ?? agency;
  if (successor && agency !== "another") return successor === "open" ? successor : resolve(successor);
  return csl === "absent" ? { silent: "no_independent_record" } : csl;
}

export const KNOWN: readonly Known[] = [];
