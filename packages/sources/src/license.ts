// SPDX-License-Identifier: AGPL-3.0-only

import type { Snapshot } from "@keraia/schema";

export type License = Snapshot["license"];

/**
 * The SPDX identifier of a Creative Commons URL. Only the international licenses: the ones ported
 * to a jurisdiction are other licenses. Everything else has no identifier here and stays unknown.
 */
export function spdxOf(url: string): string | undefined {
  const [, kind, name, version, rest] = /^https?:\/\/(?:www\.)?creativecommons\.org\/(licenses|publicdomain)\/(by(?:-nc)?(?:-sa|-nd)?|zero|mark)\/(\d\.\d)(?:\/(?!legalcode|deed)([a-z]+))?/i.exec(url) ?? [];
  if (kind === undefined || rest !== undefined) return undefined;
  return name === "zero" ? `CC0-${version}` : name === "mark" ? "public-domain" : `CC-${name!.toUpperCase()}-${version}`;
}

/** As OpenAlex writes licenses: without a version, which is why its word alone does not name one. */
export const familyOf = (spdx: string): string => (/^(?:CC0-|public-domain)/.test(spdx) ? "public-domain" : spdx.toLowerCase().replace(/-\d\.\d$/, ""));

/** The Anthology's own rule for the papers ACL published. */
export const aclLicense = (year: number): License => ({ spdx: year >= 2016 ? "CC-BY-4.0" : "CC-BY-NC-SA-3.0", url: "https://aclanthology.org/faq/copyright/", via: "acl-anthology" });

export function arxivLicense(url: string | undefined): License {
  return { spdx: (url !== undefined && spdxOf(url)) || null, ...(url !== undefined && { url }), via: "arxiv" };
}
/** arXiv gives its metadata away, and counts the abstract among them. */
export const ARXIV_METADATA: License = { spdx: "CC0-1.0", url: "https://info.arxiv.org/help/api/tou.html", via: "arxiv" };
