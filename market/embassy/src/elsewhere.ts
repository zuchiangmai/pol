// What the city's officers did in other apps that the city's log (城志) shows:
// reviews of events signed in 策展 (ev/review, shared kinds/events.ts), and the
// default installs and takedowns signed in 本城的应用 (app/default,
// app/takedown; packages/device market.ts). These are public records of the
// city; who counted when they signed is judged in city.ts against the chain.

import { type AppServices, Events, Reviews } from "@pol/app-kit";
import { base32Encode, sha256, utf8 } from "@pol/zu";

/** One review of an event, as signed: approved (`ok`) or rejected. */
export interface ReviewWord {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly ok: boolean;
  /** The event's title; empty when its record is not held. */
  readonly title: string;
}

/** One word about an app in the city's workshop: a default install or a takedown, or its undoing (`ok: false`). */
export interface AppWord {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly what: "default" | "takedown";
  readonly ok: boolean;
  /** The app's ID. */
  readonly app: string;
  /** The app's title as its listing in the city says; empty for an app with no listing here (one that came with pol). */
  readonly name: string;
}

export interface Elsewhere {
  readonly reviews: readonly ReviewWord[];
  readonly apps: readonly AppWord[];
}

/** An app's ID: the hash of its publisher's DID and its short name, base32, 26 characters (zumind 0107; @pol/device market.ts appId). */
const appIdOf = (publisher: string, name: string): string => base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);

const APP_TYPES = { default: "app/default", takedown: "app/takedown" } as const;

/** Reads every review and every app word signed to the city, each version of each path. */
export async function readElsewhere(store: AppServices["store"], did: string): Promise<Elsewhere> {
  const [reviews, events, defaults, takedowns] = await Promise.all([
    store.query({ to: did, type: Reviews.type, all: true }),
    Events.list(store, { to: did }),
    store.query({ to: did, type: APP_TYPES.default, all: true }),
    store.query({ to: did, type: APP_TYPES.takedown, all: true }),
  ]);
  const titles = new Map(events.map((e) => [`${e.by}~${e.key}`, e.body.title]));
  const reviewWords: ReviewWord[] = [];
  for (const held of reviews) {
    const item = Reviews.parse(held);
    if (item) reviewWords.push({ id: item.cid, by: item.by, at: item.at, ok: item.body.ok, title: titles.get(item.key) ?? "" });
  }

  const words: AppWord[] = [];
  for (const [what, held] of [
    ["default", defaults],
    ["takedown", takedowns],
  ] as const) {
    for (const { cid, header, body } of held) {
      // As packages/device market.ts reads them: the body names the app at its own path.
      if (!body || typeof body.app !== "string" || typeof body.ok !== "boolean" || body.app !== header.key) continue;
      words.push({ id: String(cid), by: header.by, at: Number(header.at), what, ok: body.ok, app: body.app, name: "" });
    }
  }
  if (words.length === 0) return { reviews: reviewWords, apps: words };
  // The listings are read only when there is an app to name: they carry each app's code.
  const wanted = new Set(words.map((w) => w.app));
  const names = new Map<string, string>();
  for (const { header, body } of await store.query({ to: did, type: "app/listing" })) {
    if (typeof body?.name !== "string" || typeof body.title !== "string" || body.name !== header.key) continue;
    const id = appIdOf(header.by, body.name);
    if (wanted.has(id)) names.set(id, body.title);
  }
  return { reviews: reviewWords, apps: words.map((w) => ({ ...w, name: names.get(w.app) ?? "" })) };
}
