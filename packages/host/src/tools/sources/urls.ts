// SPDX-License-Identifier: AGPL-3.0-only

// What an address may lead to, before anything is sent. The network of the kernel refuses the same again at the fetch and
// at every redirect, and only there is a name looked up. This is for telling a person or the generator at once.

import { classifyAddress, createNet } from "@keraia/kernel/net";
import { BlobStore } from "@keraia/kernel/core";
import { findArxivId, findDoi, sourceIdOf } from "@keraia/kernel/registry";
import type { HandleTarget } from "@keraia/schema";

export type UrlRefusal = "invalid_url" | "address_not_public" | "blocked_domain" | "port_not_allowed";
type Via = Extract<HandleTarget, { kind: "web" }>["via"];

const MOST_CHARS = 2_048;

/** Asks the rules of the kernel without a network: what they refuse never gets as far as `offline`. */
const rules = createNet({ blobs: new BlobStore("/nonexistent"), offline: true });

const refused = (reason: UrlRefusal): { refused: UrlRefusal } => ({ refused: reason });

/** The address as it is recorded and compared: a fragment names a place on the page and not another page. */
function parsed(input: string): { url: string } | { refused: UrlRefusal } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return refused("invalid_url");
  }
  // Whoever writes a name before the host wants it to be read as the host.
  if (!/^https?:$/.test(url.protocol) || url.username !== "" || url.password !== "" || url.hostname === "") return refused("invalid_url");
  url.hash = "";
  if (url.href.length > MOST_CHARS || /[\s\u0000-\u001f\u007f]/.test(url.href)) return refused("invalid_url");
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  const address = classifyAddress(host);
  if ((address !== "invalid" && address !== "public") || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i.test(host)) return refused("address_not_public");
  return url.port === "" ? { url: url.href } : refused("port_not_allowed");
}

export async function checkUrl(input: string): Promise<{ url: string } | { refused: UrlRefusal }> {
  const own = parsed(input);
  if ("refused" in own) return own;
  const said = await rules.fetch(own.url, { store: "hash-only", allowHttp: true });
  if (said.outcome !== "undetermined" || said.reason !== "offline") return refused("blocked_domain");
  // Without keys and addresses that somebody left in the query: a handle is recorded, and they must not be.
  return { url: said.record.url };
}

/** The same said later, when only the ledger is there: whatever passes these rules and has no handle was refused for its name. */
export const recheckUrl = (input: string): { url: string } | { refused: UrlRefusal } => parsed(input);

const ACL = /^https?:\/\/(?:www\.)?aclanthology\.org\/([a-z]\d{2}-\d{4}|\d{4}\.[a-z0-9_]+-[a-z0-9]+\.\d+)(?:\.pdf|v\d+(?:\.pdf)?)?\/?(?:[?#]|$)/i;

/**
 * What a handle for this address stands for. The page of a DOI, of arXiv or of the ACL Anthology stands for the work, which
 * is read through the registries, with its license, its versions and its retractions. A page of a publisher does not.
 */
export function targetOf(url: string, via: Via): Extract<HandleTarget, { kind: "work" | "web" }> {
  const { hostname, pathname } = new URL(url);
  const arxiv = /^(?:www\.|export\.)?arxiv\.org$/.test(hostname) && /^\/(?:abs|pdf|html)\//.test(pathname) ? findArxivId(url) : undefined;
  if (arxiv) return { kind: "work", id: `arxiv:${arxiv.id}` };
  const doi = /^(?:dx\.|www\.)?doi\.org$/.test(hostname) ? findDoi(url) : undefined;
  if (doi !== undefined) return { kind: "work", id: sourceIdOf(doi) };
  const [, paper] = ACL.exec(url) ?? [];
  if (paper !== undefined) return { kind: "work", id: `acl:${/^[a-z]/i.test(paper) ? paper.toUpperCase() : paper}` };
  return { kind: "web", id: `url:${url}`, url, via };
}

/** `citation_doi` and `citation_arxiv_id` of a page: the work it is about. */
export function workOfPage(metadata: Readonly<Record<string, string>> | undefined): Extract<HandleTarget, { kind: "work" }> | undefined {
  const arxiv = findArxivId(`arXiv:${metadata?.["citation_arxiv_id"] ?? ""}`);
  const doi = findDoi(metadata?.["citation_doi"] ?? "");
  if (doi !== undefined) return { kind: "work", id: sourceIdOf(doi) };
  return arxiv ? { kind: "work", id: `arxiv:${arxiv.id}` } : undefined;
}

