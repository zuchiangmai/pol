// The table of record types (zumind 0168): every type is declared before it
// is used, by the app that defines it. An app exports `types`, one line for
// each type of its own; pol's own types are POL_TYPES below. Put together
// (typeTable) they answer what a type is called, who reads it and how it
// grows, for the record list, for the grants an app asks for, and for the
// check that keeps a type from being used undeclared (scripts/check-market.ts).
//
// A type belongs to the app that declares it: two declarations of one type
// do not go together. Any app may read a public type; to sign another app's
// type it asks for it in its grants, as before.
//
// Changing a type: add optional fields only; when the meaning changes, declare
// a new type; a type is never renamed.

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
  { type: "city/role", word: "城", reach: "public", growth: "event", key: "its own; a step of the city's chain" },
  { type: "city/invite", word: "城", reach: "public", growth: "event", sign: "office" },
  { type: "pol/city", word: "城", reach: "public", growth: "state", sign: "city", key: "city" },
  { type: "pol/card", word: "城", reach: "public", growth: "state", sign: "office", key: "card" },
  // A coordinator's choice to turn one of the host's services on or off (zumind 0182), signed by the city: { on, by }.
  { type: "pol/svc", word: "城", reach: "public", growth: "state", sign: "city", key: "the host row's id, such as social" },
  { type: "pol/passport", word: "护照", reach: "public", growth: "state" },
  { type: "app/listing", word: "发布", reach: "public", growth: "state", key: "the app's short name" },
  { type: "app/withdrawal", word: "发布", reach: "public", growth: "state", key: "the app's short name" },
  { type: "app/takedown", word: "发布", reach: "public", growth: "state", sign: "office", key: "the app's id" },
  { type: "app/default", word: "发布", reach: "public", growth: "state", sign: "office", key: "the app's id" },
  { type: "app/desk", word: "发布", reach: "public", growth: "state", sign: "office", key: "the app's id" },
  { type: "me/box", word: "私人", reach: "self", growth: "state", key: "opaque: worked out from the slot's name with the person's key" },
  { type: "near/card", word: "在地传输", reach: "device", growth: "state" },
  // A show and its episodes, carried from V0.2; nothing here reads or writes them now (decision 0167).
  { type: "pod/show", word: "播客", reach: "public", growth: "state", key: "podcast" },
  { type: "pod/episode", word: "播客", reach: "public", growth: "state" },
  { type: "v02/record", word: "升级", reach: "public", growth: "state", sign: "city", key: "the V0.2 record's id" },
  { type: "v02/roster", word: "升级", reach: "public", growth: "state", sign: "city" },
  { type: "v02/link", word: "升级", reach: "public", growth: "state", sign: "city", key: "the V0.2 identity's id" },
  { type: "v02/from", word: "升级", reach: "public", growth: "state", key: "the V0.2 identity's id" },
]);
