// What 在地传输 hands to its view (ctx.slots.show("local", api)). The view
// came with pol and is V0.2's (packages/ui/src/views/local): the people
// nearby with this page open, a file or a few words handed to one of them,
// and what came in. What is this device's own is here and works: the history
// of what was sent and received, kept on this device only (the words of a
// text, the name and size of a file; a file's bytes stay with the page that
// received them). The nearby transport (V0.2's near service: finding the
// people, the end-to-end encrypted channel, sending bytes) is not given to
// apps yet: `open` throws.

/** Someone nearby with the page open (V0.2's near peer). */
export interface LocalPeer {
  /** Their DID. */
  readonly who: string;
  /** The name on their card. */
  readonly name: string;
  /** Where the channel reaches them. */
  readonly endpoint: string;
  /** "geo": found by the place, not the network. */
  readonly how?: string;
}

/** What came in over the channel, as it came. */
export interface LocalArrival {
  readonly who: string;
  readonly name: string;
  readonly data: Uint8Array;
  /** The way it came: "direct" or "relay". */
  readonly via: string;
}

/** What the page asks of the channel when it opens (V0.2's near.open("take", …)). */
export interface LocalOpen {
  readonly topic: string;
  onPeers(peers: readonly LocalPeer[]): void;
  onGot(got: LocalArrival): void;
}

/** The channel while the page is open. */
export interface LocalSession {
  /** Who may see this device: those who typed the same four-digit `code`, on the network or, with `cell` (a geohash), nearby. */
  place(where: { readonly code: string; readonly cell: string }): Promise<void>;
  /** Hands `data` to the device at `endpoint`, end-to-end encrypted; says the way it went: "direct" or "relay". */
  send(endpoint: string, data: Uint8Array): Promise<string>;
  close(): void;
}

/** One thing sent or received, as this device keeps it. */
export interface LocalEntry {
  readonly id: string;
  /** "in": received; "out": sent. */
  readonly dir: "in" | "out";
  /** Milliseconds since 1970. */
  readonly at: number;
  /** Who it came from or went to. */
  readonly who: string;
  readonly name: string;
  readonly kind: "file" | "text";
  /** A file's name; "" for a text. */
  readonly file: string;
  /** A file's media type; "" for a text. */
  readonly type: string;
  /** Bytes. */
  readonly size: number;
  /** A text's words; "" for a file. */
  readonly text: string;
  /** The way it went: "direct" or "relay". */
  readonly via: string;
}

export interface LocalApi {
  /** What was sent and received on this device, newest first; empty until the device's copy has been read. */
  history(): readonly LocalEntry[];
  /** Keeps one thing sent or received on this device; the oldest go past LOCAL_KEEP. */
  note(entry: Omit<LocalEntry, "id" | "at">): Promise<LocalEntry>;
  /** Calls `listener` when the history changed; what it returns stops it. */
  subscribe(listener: () => void): () => void;
  /** Opens the nearby channel. Waits for the kernel to give apps a nearby transport: throws. */
  open(how: LocalOpen): Promise<LocalSession>;
}

/** The most entries kept. */
export const LOCAL_KEEP = 200;
/** The longest text kept, in characters. */
export const LOCAL_TEXT_MAX = 20_000;
