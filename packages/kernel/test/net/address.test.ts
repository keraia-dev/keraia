// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { BlockList } from "node:net";
import { describe, test } from "node:test";
import { type AddressClass, classifyAddress } from "../../src/net/index.ts";
import { type Random, forAll } from "../support/random.ts";

const examples: Record<AddressClass, string[]> = {
  public: ["1.1.1.1", "8.8.8.8", "11.0.0.1", "172.15.255.255", "172.32.0.0", "192.167.255.255", "192.169.0.0", "100.63.255.255", "100.128.0.0", "169.253.255.255", "223.255.255.255", "2606:4700::1111", "2a00:1450:4001:82b::200e", "::ffff:1.1.1.1", "::ffff:101:101", "64:ff9b::1.1.1.1"],
  unspecified: ["0.0.0.0", "0.1.2.3", "::", "::ffff:0.0.0.0"],
  loopback: ["127.0.0.1", "127.255.255.255", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1"],
  private: ["10.0.0.0", "10.255.255.255", "172.16.0.0", "172.31.255.255", "192.168.0.1", "::ffff:10.0.0.1", "::ffff:c0a8:1", "fc00::1", "fdff:ffff::", "fec0::1", "64:ff9b:1::1", "64:ff9b::a00:1"],
  link_local: ["169.254.0.1", "169.254.170.2", "fe80::1", "febf::1", "::ffff:169.254.1.1"],
  cgnat: ["100.64.0.0", "100.127.255.255", "::ffff:100.64.0.1"],
  multicast: ["224.0.0.1", "239.255.255.255", "ff02::1", "::ffff:224.0.0.1"],
  metadata: ["169.254.169.254", "168.63.129.16", "100.100.100.200", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "fd00:ec2::254", "fd20:ce::254", "64:ff9b::a9fe:a9fe"],
  reserved: ["192.0.0.1", "192.0.2.1", "192.88.99.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "240.0.0.1", "255.255.255.255", "::2", "::7f00:1", "::ffff:0:127.0.0.1", "100::1", "2001::1", "2001:db8::1", "2002:7f00:1::", "2002:808:808::1", "3fff::1", "4000::1", "5f00::1"],
  invalid: ["", "localhost", "127.0.0.1.", "127.1", "0x7f.0.0.1", "0177.0.0.1", "2130706433", "1.2.3.256", "fe80::1%en0", "::ffff:127.0.0.1%lo0", "[::1]", "1::2::3", ":::", "12345::", " 1.1.1.1"],
};

describe("address classifier", () => {
  for (const [expected, addresses] of Object.entries(examples)) {
    test(expected, () => {
      for (const address of addresses) assert.equal(classifyAddress(address), expected, address);
    });
  }

  // node:net's BlockList is an independent implementation of prefix matching. This list is written
  // from the IANA registries, separately from the table in the code.
  const blocked = new BlockList();
  for (const [prefix, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3], ["168.63.129.16", 32]] as const) blocked.addSubnet(prefix, bits, "ipv4");
  const global6 = new BlockList();
  global6.addSubnet("2000::", 3, "ipv6");
  const blocked6 = new BlockList();
  for (const [prefix, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked6.addSubnet(prefix, bits, "ipv6");

  test("property: IPv4 agrees with an independent block list, near every boundary too", () => forAll(20_000, (random) => {
    const edges = ["0.0.0.0", "10.0.0.0", "11.0.0.0", "100.64.0.0", "100.128.0.0", "127.0.0.0", "128.0.0.0", "169.254.0.0", "169.255.0.0", "172.16.0.0", "172.32.0.0", "192.0.0.0", "192.0.1.0", "192.0.3.0", "192.88.99.0", "192.168.0.0", "192.169.0.0", "198.18.0.0", "198.20.0.0", "198.51.100.0", "203.0.113.0", "224.0.0.0"];
    const base = random.next() < 0.7 ? toNumber(random.pick(edges)) + random.int(-3, 3) : random.int(0, 2 ** 32 - 1);
    const address = toAddress((base + 2 ** 32) % 2 ** 32);
    const isPublic = !blocked.check(address, "ipv4");
    assert.equal(classifyAddress(address) === "public", isPublic, address);
    for (const mapped of [`::ffff:${address}`, `64:ff9b::${address}`]) assert.equal(classifyAddress(mapped), classifyAddress(address), mapped);
  }));

  test("property: IPv6 agrees with an independent block list, in every spelling", () => forAll(5000, (random) => {
    const head = random.pick([0x2000, 0x2001, 0x2002, 0x2606, 0x3fff, 0x3ffe, 0x4000, 0x1fff, 0xfe80, 0xfc00, 0xff02, 0x64, 0, random.int(0, 0xffff)]);
    const groups = [head, random.pick([0, 0xdb8, 0x1ff, 0x200, 0xfff, 0x1000, random.int(0, 0xffff)]), ...Array.from({ length: 6 }, () => (random.next() < 0.5 ? 0 : random.int(0, 0xffff)))];
    const spellings = spell(groups, random);
    const canonical = spellings[0]!;
    if (groups[0] === 0 || groups[0] === 0x64) { // embeds IPv4 in several ways; covered by the examples
      assert.equal(new Set(spellings.map(classifyAddress)).size, 1, canonical);
      return;
    }
    const isPublic = global6.check(canonical, "ipv6") && !blocked6.check(canonical, "ipv6");
    for (const spelling of spellings) assert.equal(classifyAddress(spelling) === "public", isPublic, spelling);
  }));
});

const toNumber = (address: string) => address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
const toAddress = (value: number) => [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

function spell(groups: number[], random: Random): string[] {
  const hex = groups.map((group) => group.toString(16));
  const full = hex.map((group) => group.padStart(4, "0")).join(":");
  const tail = `${groups[6]! >> 8}.${groups[6]! & 255}.${groups[7]! >> 8}.${groups[7]! & 255}`;
  const spellings = [hex.join(":"), full, full.toUpperCase(), `${hex.slice(0, 6).join(":")}:${tail}`];
  const zero = groups.indexOf(0);
  if (zero >= 0) {
    let end = zero;
    while (groups[end] === 0 && (end === zero || random.next() < 0.8)) end++;
    spellings.push(`${hex.slice(0, zero).join(":")}::${hex.slice(end).join(":")}`);
  }
  return spellings;
}
