/** Who reads a type: everyone the city gives it to, its signer alone (sealed), or nobody (kept on the device, never a record). */
export type Reach = "public" | "self" | "device";

/**
 * How a type grows. `state`: a path holds what is so now, and writing there again replaces it (a card, a setting, a
 * sign-up to one event). `event`: each record is one thing that happened, at a key of its own (a thought, a notice).
 * What can be worked out from records is neither: it is no record.
 */
export type Growth = "state" | "event";

export interface TypeDecl {
  /** `<class>/<kind>`. */
  readonly type: string;
  /** What people call it, in Chinese as the source of the page's words. */
  readonly word: string;
  readonly reach: Reach;
  readonly growth: Growth;
  /** Who signs one that counts, when not simply the person themself: said where the type is read. */
  readonly sign?: "host" | "office" | "city";
  /** What its key is, when that is a rule: "the event's ref", "card". */
  readonly key?: string;
}

const TYPE = /^[a-z][a-z0-9-]{0,31}\/[a-z0-9-]{1,32}$/;

/** The declarations of one app, checked: a type's name, a word, and no type twice. */
export function declareTypes(list: readonly TypeDecl[]): readonly TypeDecl[] {
  const seen = new Set<string>();
  for (const d of list) {
    if (!TYPE.test(d.type)) throw new Error(`${d.type} is not a type`);
    if (d.word.trim() === "") throw new Error(`${d.type} has no word`);
    if (seen.has(d.type)) throw new Error(`${d.type} is declared twice`);
    seen.add(d.type);
  }
  return list;
}

/** The table several apps' declarations make, by type; a type two of them declare is an error that names both. */
export function typeTable(apps: Readonly<Record<string, readonly TypeDecl[]>>): Map<string, TypeDecl & { readonly app: string }> {
  const table = new Map<string, TypeDecl & { readonly app: string }>();
  for (const [app, list] of Object.entries(apps)) {
    for (const d of declareTypes(list)) {
      const had = table.get(d.type);
      if (had) throw new Error(`${d.type} is declared by ${had.app} and by ${app}`);
      table.set(d.type, { ...d, app });
    }
  }
  return table;
}

/** The types of pol itself: the city, identity, the workshop, what a person seals for themself, and the upgrade from V0.2. */
export const POL_TYPES: readonly TypeDecl[] = declareTypes([
  { type: "city/role", word: "Cities", reach: "public", growth: "event", key: "its own; a step of the city's chain" },
  { type: "city/invite", word: "Cities", reach: "public", growth: "event", sign: "office" },
  { type: "seat/claim", word: "Cities", reach: "public", growth: "state", key: "the reserved visa's invitation CID" },
  { type: "seat/assign", word: "Cities", reach: "public", growth: "state", sign: "office", key: "the reserved visa's invitation CID" },
  { type: "seat/release", word: "Cities", reach: "public", growth: "state", key: "the reserved visa's invitation CID" },
  { type: "seat/withdraw", word: "Cities", reach: "public", growth: "state", sign: "office", key: "the reserved visa's invitation CID" },
  { type: "pol/city", word: "Cities", reach: "public", growth: "state", sign: "city", key: "city" },
  { type: "pol/card", word: "Cities", reach: "public", growth: "state", sign: "office", key: "card" },
  { type: "pol/svc", word: "Cities", reach: "public", growth: "state", sign: "city", key: "the host row's id, such as social" },
  { type: "pol/passport", word: "Passport", reach: "public", growth: "state" },
  { type: "pol/note", word: "Notes", reach: "public", growth: "state" },
  { type: "garden/name", word: "Handle", reach: "public", growth: "state", key: "the name" },
  { type: "site/card", word: "Profile Card", reach: "public", growth: "state", key: "card" },
  { type: "app/listing", word: "Releases", reach: "public", growth: "state", key: "the app's short name" },
  { type: "app/withdrawal", word: "Releases", reach: "public", growth: "state", key: "the app's short name" },
  { type: "app/takedown", word: "Releases", reach: "public", growth: "state", sign: "office", key: "the app's id" },
  { type: "app/default", word: "Releases", reach: "public", growth: "state", sign: "office", key: "the app's id" },
  { type: "app/desk", word: "Releases", reach: "public", growth: "state", sign: "office", key: "the app's id" },
  { type: "me/box", word: "Private", reach: "self", growth: "state", key: "opaque: worked out from the slot's name with the person's key" },
  { type: "near/card", word: "Nearby", reach: "device", growth: "state" },
  { type: "pod/show", word: "Podcasts", reach: "public", growth: "state", key: "podcast" },
  { type: "pod/episode", word: "Podcasts", reach: "public", growth: "state" },
  { type: "tape/reel", word: "Recording", reach: "public", growth: "state", sign: "office", key: "the reel's key" },
  { type: "form/def", word: "Forms", reach: "public", growth: "state", key: "scope:target" },
  { type: "form/entry", word: "Forms", reach: "public", growth: "state", key: "submission key or form key" },
  { type: "form/review", word: "Forms", reach: "public", growth: "state", sign: "office", key: "the form/entry record's id" },
  { type: "id/badge", word: "Identity", reach: "public", growth: "state", key: "the badge's slug" },
  { type: "id/grant", word: "身份发放", reach: "public", growth: "state", key: "badge~person" },
  { type: "id/cohort", word: "Cohort", reach: "public", growth: "state", sign: "office", key: "the cohort's slug" },
  { type: "v02/record", word: "Upgrade", reach: "public", growth: "state", sign: "city", key: "the V0.2 record's id" },
  { type: "v02/roster", word: "Upgrade", reach: "public", growth: "state", sign: "city" },
  { type: "v02/link", word: "Upgrade", reach: "public", growth: "state", sign: "city", key: "the V0.2 identity's id" },
  { type: "v02/from", word: "Upgrade", reach: "public", growth: "state", key: "the V0.2 identity's id" },
  { type: "upgrade/steps", word: "Upgrade Progress", reach: "device", growth: "state", key: "the city's DID" },
]);
