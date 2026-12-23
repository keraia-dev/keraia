// SPDX-License-Identifier: AGPL-3.0-only

import { isIPv4, isIPv6 } from "node:net";

/** Only `public` may be contacted. The other classes exist for messages and tests. */
export type AddressClass = "public" | "unspecified" | "loopback" | "private" | "link_local" | "cgnat" | "multicast" | "metadata" | "reserved" | "invalid";

type Block = [prefix: string, bits: number, kind: AddressClass];

// First match wins. Sources: IANA special-purpose address registries for IPv4 and IPv6;
// metadata addresses are those of AWS, GCP, Azure (a public address), Alibaba.
const V4: Block[] = [
  ["169.254.169.254", 32, "metadata"], ["168.63.129.16", 32, "metadata"], ["100.100.100.200", 32, "metadata"],
  ["0.0.0.0", 8, "unspecified"], ["10.0.0.0", 8, "private"], ["100.64.0.0", 10, "cgnat"], ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link_local"], ["172.16.0.0", 12, "private"], ["192.0.0.0", 24, "reserved"], ["192.0.2.0", 24, "reserved"],
  ["192.88.99.0", 24, "reserved"], ["192.168.0.0", 16, "private"], ["198.18.0.0", 15, "reserved"], ["198.51.100.0", 24, "reserved"],
  ["203.0.113.0", 24, "reserved"], ["224.0.0.0", 4, "multicast"], ["240.0.0.0", 4, "reserved"],
  ["0.0.0.0", 0, "public"],
];
const V6: Block[] = [
  ["fd00:ec2::254", 128, "metadata"], ["fd20:ce::254", 128, "metadata"],
  ["::", 128, "unspecified"], ["::1", 128, "loopback"],
  ["64:ff9b:1::", 48, "private"], ["fc00::", 7, "private"], ["fec0::", 10, "private"], ["fe80::", 10, "link_local"], ["ff00::", 8, "multicast"],
  ["2001::", 23, "reserved"], ["2001:db8::", 32, "reserved"], ["2002::", 16, "reserved"], ["3fff::", 20, "reserved"],
  // Global unicast is 2000::/3; whatever is outside of it and not named above is not assigned.
  ["2000::", 3, "public"], ["::", 0, "reserved"],
];
/** IPv4-mapped and NAT64 addresses lead to the IPv4 address in their last 32 bits. */
const EMBEDS_V4 = [["::ffff:0:0", 96], ["64:ff9b::", 96]] as const;

const v4 = (address: string): bigint => address.split(".").reduce((sum, part) => sum * 256n + BigInt(part), 0n);

function v6(address: string): bigint {
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (tail) {
    const low = v4(tail[2]!);
    address = `${tail[1]}${(low >> 16n).toString(16)}:${(low & 0xffffn).toString(16)}`;
  }
  const [left = "", right] = address.split("::");
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = groups(left);
  const rest = groups(right ?? "");
  const zeros = Array<string>(8 - head.length - rest.length).fill("0");
  return [...head, ...zeros, ...rest].reduce((sum, group) => sum * 65536n + BigInt(`0x${group}`), 0n);
}

const compile = (blocks: readonly (readonly [string, number, AddressClass?])[], width: number, parse: (address: string) => bigint) =>
  blocks.map(([prefix, bits, kind]) => ({ prefix: parse(prefix) >> BigInt(width - bits), shift: BigInt(width - bits), kind }));
const TABLE_V4 = compile(V4, 32, v4);
const TABLE_V6 = compile(V6, 128, v6);
const EMBEDDING = compile(EMBEDS_V4, 128, v6);

const lookup = (table: ReturnType<typeof compile>, value: bigint) => table.find(({ prefix, shift }) => value >> shift === prefix);

/** Classifies an address as a resolver or a URL host (without brackets) gives it. Anything unusual is `invalid`. */
export function classifyAddress(address: string): AddressClass {
  if (isIPv4(address)) return lookup(TABLE_V4, v4(address))!.kind!;
  // A zone index only makes sense for addresses that are blocked anyway.
  if (!isIPv6(address) || address.includes("%")) return "invalid";
  const value = v6(address);
  if (lookup(EMBEDDING, value)) return lookup(TABLE_V4, value & 0xffffffffn)!.kind!;
  return lookup(TABLE_V6, value)!.kind!;
}
