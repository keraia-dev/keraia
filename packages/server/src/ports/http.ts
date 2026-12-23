// SPDX-License-Identifier: AGPL-3.0-only

import type { Commands } from "./commands.ts";
import type { Identity } from "./human.ts";
import type { Queries, Routes } from "./routes.ts";
import type { TcpAccess } from "./start.ts";

/** What `--tcp` and `--allow-origin` ask for. There is no field for an address: a port is open on loopback only. */
export interface TcpOptions {
  readonly port: number;
  /** Web pages that may call, each as a browser writes it in `Origin`. None by default. */
  readonly origins?: readonly string[];
}

/** HTTP. Listeners, admission, routing, decoding, answers. The only module that sees a request. */
export interface Http {
  /**
   * Binds the socket and, if asked, a port. From now on `getHealth` answers and everything else is `starting`. Throws
   * `StartError("port_in_use")`. Resolves with what a client needs for the port.
   */
  listen(socket: string, tcp?: TcpOptions): Promise<TcpAccess | undefined>;
  /** Binds the socket again after somebody has removed its file. Open connections go on, and so does the port. */
  rebind(socket: string): void;
  /** Hands over what the operations need. Called once, before `Life.ready`. */
  open(app: { readonly routes: Routes; readonly commands: Commands; readonly queries: Queries; readonly identity: Identity }): void;
}
