// 在地传输's hold on the device's 同网 while its page is open: V0.2's local on
// the page's side, in the interface plugin (dsh's interface adapter; zumind
// 0160), handed to the page as one source (`Nearby`) and a few actions.
//
// - The page is on the channel only while someone looks at it: the source opens the channel (the model's `open`,
//   through the app's grant) when the page starts listening, and closes it when the page stops, as useFile holds an
//   address only while it is shown. Someone with no identity is not put on it: their card would have no name.
// - Who may see this device: no code, those on the same network; four digits, those who typed the same, on the same
//   network or nearby. Only with a code is the device's place asked for (the four digits are the person's own
//   typing, so the browser asks), folded into a cell of about 150 m; the place stops with the page.
// - What comes in is unframed (frame.ts) and kept by the model on this device; a file's bytes stay here, in this
//   page's memory, and go with it, as in V0.2. A picture is shown from them.
// - Reading the files picked, saving one received and copying a text are the browser's, here too.

import { cell, type Source } from "@pol/app-kit";
import type { LocalArrival, LocalModel, LocalPeer, LocalSession } from "../model.ts";
import { type Head, pack, unpack } from "./frame.ts";
import { geohash } from "./geohash.ts";

/** The most handed over at once, in MB: the channel takes 64 MB at a time, and the head needs a little. */
export const MAX_MB = 60;
/** How long the way a thing went stays beside the person, in milliseconds. */
const SAID_MS = 5000;

/** Where finding the device's place stands: "" not asked, "wait" being found, "on" found, "none" not to be had. */
export type Spot = "" | "wait" | "on" | "none";

/** The page on the channel. */
export interface Nearby {
  /**
   * "opening": the channel is being opened (for someone with no identity, it is not); "open"; "none": this device has no
   * 同网; "crowded": the city's host already holds as many devices on this network as may see one another.
   */
  readonly state: "opening" | "open" | "none" | "crowded";
  readonly peers: readonly LocalPeer[];
  /** What is under way for a person, by endpoint: "sending", then for a few seconds the way it went ("direct", "relay"). */
  readonly busy: Readonly<Record<string, string>>;
  /** The four digits typed; "" for none. */
  readonly code: string;
  readonly spot: Spot;
  /** The pictures that came in while the page is open, by entry: the address each is shown from. */
  readonly thumbs: Readonly<Record<string, string>>;
}

/** How handing a thing over went: "sent"; "big", past MAX_MB; "failed"; "closed", the page is off the channel. */
export type Sent = "sent" | "big" | "failed" | "closed";

export interface NearbyHold {
  readonly source: Source<Nearby>;
  /** The code the page says who may see it by: four digits, or "" for none. */
  setCode(code: string): void;
  sendFile(endpoint: string, file: File): Promise<Sent>;
  sendText(endpoint: string, text: string): Promise<Sent>;
  /** Saves a file received while the page is open; false when its bytes went with an earlier page. */
  save(id: string): boolean;
  /** Copies `text`; false when the browser would not. */
  copy(text: string): Promise<boolean>;
  /** Opens the channel if the page is looked at and is not on it: the person may have an identity now. */
  retry(): void;
  /** Takes the page off the channel for good. */
  dispose(): void;
}

const OFF: Nearby = Object.freeze({ state: "opening", peers: [], busy: {}, code: "", spot: "", thumbs: {} });
const PICTURE = /^image\/(png|jpeg|gif|webp)$/;

/** `record` without `key`. */
const without = (record: Readonly<Record<string, string>>, key: string): Readonly<Record<string, string>> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

/** The page's hold on the channel `model` opens; `me` is the person on this device, if any. */
export function nearbyOf(model: LocalModel, me: () => string | undefined): NearbyHold {
  const now = cell<Nearby>(OFF);
  const change = (part: Partial<Nearby>): void => {
    const was = now.getSnapshot();
    if ((Object.keys(part) as (keyof Nearby)[]).every((key) => Object.is(was[key], part[key]))) return;
    now.set({ ...was, ...part });
  };

  let watchers = 0;
  let dead = false;
  // One more each time the page lets go of the channel: what comes back for an earlier hold is let go too.
  let hold = 0;
  let session: LocalSession | undefined;
  let opening = false;
  let where = "";
  let watch: number | undefined;
  const bodies = new Map<string, { readonly body: Uint8Array; readonly url?: string }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const place = (): void => {
    const { code } = now.getSnapshot();
    session?.place({ code, cell: code ? where : "" }).catch(() => {});
  };

  const locate = (): void => {
    if (watch !== undefined || !now.getSnapshot().code) return;
    const geolocation = globalThis.navigator?.geolocation;
    if (!geolocation) {
      change({ spot: "none" });
      return;
    }
    change({ spot: "wait" });
    const mine = hold;
    watch = geolocation.watchPosition(
      (found) => {
        if (mine !== hold) return;
        change({ spot: "on" });
        const at = geohash(found.coords.latitude, found.coords.longitude, 7);
        if (at === where) return;
        where = at;
        place();
      },
      () => {
        if (mine !== hold) return;
        where = "";
        change({ spot: "none" });
        place();
      },
      { enableHighAccuracy: false, maximumAge: 60e3, timeout: 20e3 },
    );
  };
  const unlocate = (): void => {
    if (watch !== undefined) globalThis.navigator?.geolocation?.clearWatch(watch);
    watch = undefined;
    where = "";
  };

  const take = (got: LocalArrival, mine: number): void => {
    let framed: ReturnType<typeof unpack>;
    try {
      framed = unpack(got.data);
    } catch {
      return;
    }
    const { head, body } = framed;
    const type = String(head.type || "");
    const url = PICTURE.test(type) ? URL.createObjectURL(new Blob([body as Uint8Array<ArrayBuffer>], { type })) : undefined;
    const item = {
      dir: "in",
      who: got.who,
      name: got.name,
      via: got.via,
      kind: head.kind,
      file: String(head.name || "").slice(0, 200),
      type,
      size: body.length,
      text: head.kind === "text" ? new TextDecoder().decode(body) : "",
    } as const;
    model.note(item).then(
      (kept) => {
        if (mine !== hold) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        bodies.set(kept.id, url ? { body, url } : { body });
        if (url) change({ thumbs: { ...now.getSnapshot().thumbs, [kept.id]: url } });
      },
      (err: unknown) => {
        console.error(err);
        if (url) URL.revokeObjectURL(url);
      },
    );
  };

  const start = (): void => {
    if (dead || watchers === 0 || session || opening || !me()) return;
    opening = true;
    const mine = hold;
    model
      .open({
        topic: "local",
        onPeers: (peers) => {
          if (mine === hold) change({ peers });
        },
        onGot: (got) => {
          if (mine === hold) take(got, mine);
        },
      })
      .then(
        (opened) => {
          opening = false;
          if (mine !== hold || dead) {
            opened.close();
            return start();
          }
          session = opened;
          change({ state: "open" });
          if (now.getSnapshot().code) locate();
          place();
        },
        (err: unknown) => {
          console.warn(err);
          opening = false;
          const crowded = typeof err === "object" && err !== null && (err as { word?: unknown }).word === "crowded";
          if (mine === hold) change({ state: crowded ? "crowded" : "none" });
          else start();
        },
      );
  };

  const stop = (): void => {
    hold += 1;
    session?.close();
    session = undefined;
    unlocate();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const { url } of bodies.values()) if (url) URL.revokeObjectURL(url);
    bodies.clear();
    now.set(OFF);
  };

  const send = async (endpoint: string, head: Head, body: Uint8Array): Promise<Sent> => {
    const open = session;
    if (!open) return "closed";
    const mine = hold;
    change({ busy: { ...now.getSnapshot().busy, [endpoint]: "sending" } });
    const peer = now.getSnapshot().peers.find((p) => p.endpoint === endpoint);
    let sent: Sent = "sent";
    try {
      const via = await open.send(endpoint, pack(head, body));
      if (mine === hold) change({ busy: { ...now.getSnapshot().busy, [endpoint]: via } });
      // What was sent is kept on this device too.
      if (peer) {
        const file = head.kind === "file";
        model
          .note({
            dir: "out",
            who: peer.who,
            name: peer.name,
            via,
            kind: head.kind,
            file: file ? String(head.name || "") : "",
            type: file ? String(head.type || "") : "",
            size: body.length,
            text: file ? "" : new TextDecoder().decode(body),
          })
          .catch((err: unknown) => console.error(err));
      }
    } catch {
      sent = "failed";
      if (mine === hold) change({ busy: without(now.getSnapshot().busy, endpoint) });
    }
    if (mine === hold) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        change({ busy: without(now.getSnapshot().busy, endpoint) });
      }, SAID_MS);
      timers.add(timer);
    }
    return sent;
  };

  const source: Source<Nearby> = {
    getSnapshot: now.getSnapshot,
    subscribe(listener) {
      const off = now.subscribe(listener);
      watchers += 1;
      if (watchers === 1) start();
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        off();
        watchers -= 1;
        if (watchers === 0) stop();
      };
    },
  };

  return {
    source,
    setCode(code) {
      if (code === now.getSnapshot().code) return;
      change({ code });
      if (code) locate();
      else {
        unlocate();
        change({ spot: "" });
      }
      place();
    },
    async sendFile(endpoint, file) {
      if (file.size > MAX_MB * 1e6) return "big";
      return send(endpoint, { kind: "file", name: file.name, type: file.type }, new Uint8Array(await file.arrayBuffer()));
    },
    sendText: (endpoint, text) => send(endpoint, { kind: "text" }, new TextEncoder().encode(text)),
    save(id) {
      const held = bodies.get(id);
      if (!held) return false;
      const entry = model.sources.history.getSnapshot().find((e) => e.id === id);
      const a = document.createElement("a");
      a.href =
        held.url ??
        URL.createObjectURL(new Blob([held.body as Uint8Array<ArrayBuffer>], { type: entry?.type || "application/octet-stream" }));
      a.download = entry?.file || "file";
      a.click();
      if (!held.url) setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      return true;
    },
    async copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
    retry: start,
    dispose() {
      dead = true;
      stop();
    },
  };
}
