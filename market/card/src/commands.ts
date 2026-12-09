import {
  type ActionErrorCode,
  type ActionOutcome,
  type CommandData,
  type CommandDefinition,
  defineCommands,
  personSlug,
  refused,
  resolvePersonSlug,
  runCommand,
  type Schema,
  s,
  shortName,
} from "@pol/app-kit";
import type { CardSnap, PersonCardProfile, ResolvedContact, SaveCardContactInput, SaveCardInput } from "./model.ts";

const CONTACT_KINDS = ["telegram", "wechat", "x", "email", "whatsapp", "discord", "signal", "github", "website", "other"] as const;

export interface CardCommandOps {
  readCards(): Promise<CardSnap>;
  saveCard(input: SaveCardInput): Promise<void>;
  removeCard(): Promise<{ readonly removed: boolean; readonly did: string }>;
}

const contactInputSchema = s.object({
  kind: s.doc(s.oneOf(...CONTACT_KINDS), "Contact channel kind"),
  value: s.doc(s.text(160), "Handle, username, email, or URL"),
  label: s.optional(s.doc(s.string(40), "Optional custom label")),
});

const serializedContactSchema = s.object({
  kind: s.oneOf(...CONTACT_KINDS),
  label: s.string(),
  mode: s.oneOf("open", "copy", "email"),
  value: s.string(),
  href: s.optional(s.string()),
});

const cardItemFields = {
  did: s.doc(s.string(), "Person DID"),
  slug: s.doc(s.string(), "Person @handle or short u-code"),
  name: s.doc(s.string(), "Resolved display name"),
  cardName: s.doc(s.string(), "Card-specific display name"),
  handle: s.doc(s.string(), "Claimed garden handle, or empty"),
  bio: s.doc(s.string(), "Public one-line bio"),
  hasAvatar: s.boolean(),
  hasGarden: s.boolean(),
  pending: s.boolean(),
  role: s.oneOf("coordinator", "curator", "resident", "visitor"),
  contacts: s.array(serializedContactSchema),
};

const cardItemSchema = s.object(cardItemFields);

const cardGetRetSchema = s.object({
  ...cardItemFields,
  nextCursor: s.optional(s.string()),
});

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf?: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = keyOf ? all.findIndex((item) => keyOf(item) === trimmed) : -1;
    if (matched >= 0) {
      start = matched + 1;
    } else {
      const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = match ? Math.min(all.length, Number.parseInt(match[1] ?? "0", 10)) : all.length;
    }
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const last = page.at(-1);
  const lastKey = last !== undefined && keyOf ? keyOf(last) : "";
  return { items: page, nextCursor: lastKey !== "" ? lastKey : String(start + page.length) };
}

function serializeContact(c: ResolvedContact) {
  if (c.mode === "open") {
    return { kind: c.kind, label: c.label, mode: c.mode, value: c.display, href: c.href };
  }
  if (c.mode === "email") {
    return { kind: c.kind, label: c.label, mode: c.mode, value: c.email, href: c.href };
  }
  return { kind: c.kind, label: c.label, mode: c.mode, value: c.value };
}

function serializeProfile(profile: PersonCardProfile, peers: readonly string[]) {
  return {
    did: profile.did,
    slug: personSlug(profile.did, profile.handle || undefined, peers),
    name: profile.name || (profile.handle ? `@${profile.handle}` : shortName(profile.did)),
    cardName: profile.cardName,
    handle: profile.handle,
    bio: profile.bio,
    hasAvatar: Boolean(profile.avatar),
    hasGarden: profile.hasGarden,
    pending: profile.pending,
    role: profile.role,
    contacts: profile.contacts.map(serializeContact),
  };
}

function resolveCardPerson(target: string, snap: CardSnap): PersonCardProfile | undefined {
  const raw = target.trim();
  if (raw === "") return undefined;
  const profiles = Object.values(snap.people);
  const peers = profiles.map((p) => p.did);
  const didByHandle = new Map<string, string>();
  for (const p of profiles) {
    if (p.handle) didByHandle.set(p.handle.toLowerCase(), p.did);
  }
  const did =
    resolvePersonSlug(raw, peers, {
      handleOf: (d) => snap.people[d]?.handle || undefined,
      didOfHandle: (h) => didByHandle.get(h),
    }) ?? didByHandle.get(raw.toLowerCase());
  return did ? snap.people[did] : undefined;
}

function errorCodeOfMessage(msg: string): ActionErrorCode | undefined {
  if (msg.includes("Sign in first") || msg.includes("archived")) return "forbidden";
  if (msg.includes("Not in a city")) return "not_found";
  return undefined;
}

async function runMapped<T>(fn: () => Promise<T>, nextStep: string) {
  const res = await runCommand(fn, nextStep);
  if (res.ok) return res;
  const code = errorCodeOfMessage(res.error.messageKey);
  return code ? { ok: false as const, error: { ...res.error, code } } : res;
}

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function cardCommands(ops: CardCommandOps) {
  const defs = {
    list: cmd({
      doc: "List public profile cards in the current city.",
      effect: "read",
      args: s.object({
        role: s.optional(s.doc(s.oneOf("coordinator", "curator", "resident", "visitor"), "Filter by city role")),
        search: s.optional(s.doc(s.string(256), "Filter cards by name, @handle, bio, or contact value")),
        limit: s.optional(s.doc(s.int(), "Maximum number of cards to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        me: s.string(),
        city: s.optional(s.string()),
        cityName: s.string(),
        closed: s.boolean(),
        cards: s.array(cardItemSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry card.list.",
      async run(args) {
        const snap = await ops.readCards();
        const profiles = Object.values(snap.people);
        const peers = profiles.map((p) => p.did);
        let items = profiles
          .map((p) => serializeProfile(p, peers))
          .sort((a, b) => a.name.localeCompare(b.name) || a.did.localeCompare(b.did));
        if (args.role !== undefined) {
          items = items.filter((c) => c.role === args.role);
        }
        if (args.search !== undefined && args.search.trim() !== "") {
          const needle = args.search.trim().toLowerCase().replace(/^@+/, "");
          items = items.filter(
            (c) =>
              c.name.toLowerCase().includes(needle) ||
              c.handle.toLowerCase().includes(needle) ||
              c.did.toLowerCase().includes(needle) ||
              c.bio.toLowerCase().includes(needle) ||
              c.contacts.some((ct) => ct.value.toLowerCase().includes(needle)),
          );
        }
        const page = paginateItems(items, args.limit, args.cursor, (c) => c.did);
        return {
          ok: true,
          data: {
            me: snap.me,
            ...(snap.city !== null ? { city: snap.city } : {}),
            cityName: snap.cityName,
            closed: snap.closed,
            cards: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    get: cmd({
      doc: "Show one person's profile card by @handle, u-code, or DID (defaults to the signed-in user).",
      effect: "read",
      args: s.object({
        person: s.optional(s.doc(s.text(256), "Person @handle, u-code, or DID (omit for own card)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of contacts to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: cardGetRetSchema,
      errs: {
        forbidden: "Sign in first or pass --person to view someone else's card.",
        not_found: "No matching profile card was found.",
      },
      nextStep: "Check local device storage and retry card.get.",
      async run({ person, limit, cursor }) {
        const snap = await ops.readCards();
        const peers = Object.keys(snap.people);
        const formatCard = (profile: PersonCardProfile) => {
          const base = serializeProfile(profile, peers);
          const page = paginateItems(base.contacts, limit, cursor);
          return {
            ...base,
            contacts: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          };
        };
        if (person === undefined || person.trim() === "") {
          if (snap.me === "") {
            return refused("forbidden", "Sign in first.", undefined, "Sign in on this device or pass --person <@handle|did>.");
          }
          const own = snap.people[snap.me] ?? {
            did: snap.me,
            name: "",
            cardName: "",
            handle: "",
            bio: "",
            links: [],
            contacts: [],
            hasGarden: false,
            pending: false,
            role: "visitor" as const,
          };
          return { ok: true, data: formatCard(own) };
        }
        const found = resolveCardPerson(person, snap);
        if (!found) {
          return refused("not_found", "Card not found.", "person", "Run card.list to see available @handles and DIDs in this city.");
        }
        return { ok: true, data: formatCard(found) };
      },
    }),
    set: cmd({
      doc: "Create or update the signed-in user's public profile card in the current city.",
      effect: "write",
      args: s.object({
        name: s.optional(s.doc(s.string(80), "Display name")),
        bio: s.optional(s.doc(s.string(240), "Short public bio")),
        contacts: s.optional(s.doc(s.array(contactInputSchema, 8), "Contact channels")),
        avatarBytes: s.optional(s.doc(s.bytes(5_000_000), "Raw image bytes for a new avatar")),
        avatarMime: s.optional(s.doc(s.string(64), "MIME type for avatarBytes (e.g. image/png)")),
        clearAvatar: s.optional(s.doc(s.boolean(), "Remove the current avatar")),
      }),
      ret: s.object({
        did: s.string(),
        name: s.string(),
        bio: s.string(),
        contactCount: s.int(),
        hasAvatar: s.boolean(),
        pending: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first or city has been archived.",
        not_found: "Not in a city right now.",
      },
      run: (args) =>
        runMapped(async () => {
          const snap = await ops.readCards();
          const current = snap.me !== "" ? snap.people[snap.me] : undefined;
          const existingContacts: SaveCardContactInput[] = (current?.links ?? []).map((link) => ({
            kind: link.kind ?? "other",
            value: link.value && link.value.trim() !== "" ? link.value : link.url,
            ...(link.label ? { label: link.label } : {}),
          }));
          const avatar: SaveCardInput["avatar"] =
            args.avatarBytes !== undefined
              ? { bytes: args.avatarBytes, mime: args.avatarMime?.trim() || "image/png" }
              : args.clearAvatar === true
                ? "clear"
                : "keep";
          await ops.saveCard({
            name: args.name ?? current?.cardName ?? current?.name ?? "",
            bio: args.bio ?? current?.bio ?? "",
            contacts: args.contacts ?? existingContacts,
            avatar,
          });
          const updated = await ops.readCards();
          const profile = updated.people[updated.me];
          return {
            did: updated.me,
            name: profile?.name ?? "",
            bio: profile?.bio ?? "",
            contactCount: profile?.contacts.length ?? 0,
            hasAvatar: Boolean(profile?.avatar),
            pending: profile?.pending ?? false,
          };
        }, "Ensure you are signed in to an active city and retry card.set."),
    }),
    remove: cmd({
      doc: "Remove the signed-in user's public profile card from the current city.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        removed: s.boolean(),
        did: s.string(),
      }),
      errs: {
        forbidden: "Sign in first or city has been archived.",
        not_found: "Not in a city right now.",
      },
      run: () => runMapped(() => ops.removeCard(), "Ensure you are signed in to an active city and retry card.remove."),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type CardCommands = ReturnType<typeof cardCommands>;
export type SetCardOutput = CommandData<CardCommands["set"]>;
