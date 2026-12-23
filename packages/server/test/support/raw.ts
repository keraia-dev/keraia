// SPDX-License-Identifier: AGPL-3.0-only

import { type Socket, connect } from "node:net";
import { within } from "./wait.ts";

/** Literal bytes on the socket. For framing no HTTP client would produce, and for clients that are slow or stop reading. */
export class RawClient {
  readonly #socket: Socket;
  #received = Buffer.alloc(0);
  #more = Promise.withResolvers<void>();
  #ended = false;

  private constructor(socket: Socket) {
    this.#socket = socket;
    const arrived = () => {
      this.#more.resolve();
      this.#more = Promise.withResolvers<void>();
    };
    socket.on("data", (bytes) => {
      this.#received = Buffer.concat([this.#received, bytes as Buffer]);
      arrived();
    });
    // A refused connection may be reset; for a test that is an end like any other.
    socket.on("error", () => {});
    // Where nothing is left to read or write, only `end` comes: our side of the connection stays open. macOS adds a reset.
    for (const end of ["end", "close"]) socket.on(end, () => {
      this.#ended = true;
      arrived();
    });
  }

  static open(path: string): Promise<RawClient> {
    return within(new Promise((resolve, reject) => {
      const socket = connect({ path, allowHalfOpen: true });
      socket.once("error", reject);
      socket.once("connect", () => resolve(new RawClient(socket)));
    }), () => `cannot connect to ${path}`);
  }

  get ended(): boolean { return this.#ended; }

  send(bytes: string | Uint8Array): void { this.#socket.write(bytes); }
  /** Waits until the system has taken all of it: then the server has read everything but what the buffers of a socket hold. */
  sendAll(bytes: string | Uint8Array): Promise<void> {
    return within(new Promise((resolve) => { this.#socket.write(bytes, () => resolve()); }), () => "the server does not read what is sent");
  }

  /** Takes nothing from the socket any more, so its buffers fill up. */
  stall(): void { this.#socket.pause(); }
  resume(): void { this.#socket.resume(); }

  /** Everything up to and including `mark`; it is then gone from the buffer. */
  async readTo(mark: string): Promise<string> {
    for (;;) {
      const at = this.#received.indexOf(mark);
      if (at !== -1) {
        const text = this.#received.subarray(0, at + mark.length).toString("utf8");
        this.#received = this.#received.subarray(at + mark.length);
        return text;
      }
      if (this.#ended) throw new Error(`the server closed the connection before ${JSON.stringify(mark)}: ${this.#received.toString("utf8").slice(0, 500)}`);
      await within(this.#more.promise, () => `${JSON.stringify(mark)} did not arrive, but ${JSON.stringify(this.#received.toString("utf8").slice(0, 500))}`);
    }
  }

  /** Says that nothing more will be sent, and goes on reading. */
  halfClose(): void { this.#socket.end(); }
  /** Goes away without a word. */
  destroy(): void { this.#socket.destroy(); }
}
