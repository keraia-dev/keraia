// SPDX-License-Identifier: AGPL-3.0-only

import { parseArgs } from "node:util";

export interface ServeArguments {
  readonly detach: boolean;
  readonly restart: boolean;
  readonly port?: number;
  readonly origins: readonly string[];
  readonly trust?: string;
  readonly acceptLedger?: string;
}

export const USAGE = `usage: keraia serve [--detach [--restart]] [--tcp <port> [--allow-origin <origin>]...] [--trust <hash>] [--accept-ledger <cursor>]`;

/** Throws an `Error` with a sentence for the person. */
export function parseServe(args: readonly string[]): ServeArguments {
  const { values } = parseArgs({
    args: [...args], strict: true, allowPositionals: false,
    options: {
      detach: { type: "boolean", default: false }, restart: { type: "boolean", default: false }, tcp: { type: "string" }, "allow-origin": { type: "string", multiple: true, default: [] },
      trust: { type: "string" }, "accept-ledger": { type: "string" },
    },
  });
  const { detach, restart, tcp, trust, "allow-origin": origins, "accept-ledger": acceptLedger } = values;
  if (restart && !detach) throw new Error("--restart works only with --detach");
  if (origins.length > 0 && tcp === undefined) throw new Error("--allow-origin works only with --tcp");
  if (tcp !== undefined && !(/^[1-9][0-9]{0,4}$/.test(tcp) && Number(tcp) < 65_536)) throw new Error("--tcp takes a port from 1 to 65535");
  if (!origins.every(isOrigin)) throw new Error("--allow-origin takes an origin as browsers send it, like https://client.example, without a slash at the end");
  return { detach, restart, origins, ...(tcp !== undefined && { port: Number(tcp) }), ...(trust !== undefined && { trust }), ...(acceptLedger !== undefined && { acceptLedger }) };
}

/** The rule of the server, which would end its start without a reason that a person understands. */
const isOrigin = (text: string): boolean => /^https?:\/\/[^*]+$/.test(text) && URL.parse(text)?.origin === text;

/** The options about the port once more, for the server and for the command of an offer. */
export const portArguments = ({ port, origins }: Pick<ServeArguments, "port" | "origins">): string[] =>
  port === undefined ? [] : ["--tcp", String(port), ...origins.flatMap((origin) => ["--allow-origin", origin])];
