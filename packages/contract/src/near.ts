// Near (同网) as an app opens it (packages/device near.ts): the devices nearby with the same page open, and what one hands
// another, end-to-end encrypted.

/** "take": waits for others to hand it something; "give": hands something over, and is listed only to be recognised. */
export type NearRole = "take" | "give";

/** Someone nearby whose card checked, with the same topic open. */
export interface NearPeer {
  readonly endpoint: string;
  /** Their DID: the card's signer. */
  readonly who: string;
  /** The name on their card; "" when they have none. */
  readonly name: string;
  readonly role: NearRole;
  readonly topic: string;
  /** "net": on the same network; "geo": near by place, with the same code. */
  readonly how: "net" | "geo";
}

/** What a listed device handed over. */
export interface NearArrival {
  readonly who: string;
  readonly name: string;
  readonly endpoint: string;
  readonly data: Uint8Array;
  /** The way it came: "direct" or "relay". */
  readonly via: string;
}

export interface NearOpen {
  /** What is handed over, so that two uses do not mix (`local` for 在地传输); a-z, at most 16. */
  readonly topic?: string;
  /** The devices listed now: called each time one comes or goes. */
  readonly onPeers?: (peers: readonly NearPeer[]) => void;
  readonly onGot?: (got: NearArrival) => void;
}

/** Who may see this device: a four-digit code ("" for none) and, with a code, a 7-character geohash cell ("" for none). */
export interface NearPlace {
  readonly code?: string;
  readonly cell?: string;
}

export type NearSendState = "connecting" | "sending" | "done";

/** One open session. */
export interface NearSession {
  /** Changes the code and the cell; the host's list follows. */
  place(where?: NearPlace): Promise<void>;
  /**
   * Hands `data` to a listed device, end-to-end encrypted; resolves once it
   * said it has it, with the way it went: "direct" or "relay".
   */
  send(to: string, data: Uint8Array | string, onState?: (state: NearSendState, share?: number, via?: string) => void): Promise<string>;
  close(): Promise<void>;
}
