import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  personSlug,
  resolvePersonSlug,
  s,
  shortName,
} from "@pol/app-kit";
import type {
  CardRoleBadge,
  CardSnap,
  ContactKind,
  PersonCardProfile,
  ResolvedContact,
  SaveCardContactInput,
  SaveCardInput,
} from "./model.ts";

const CONTACT_KINDS = ["telegram", "wechat", "x", "email", "whatsapp", "discord", "signal", "github", "website", "other"] as const;

export interface SerializedContact {
  readonly kind: ContactKind;
  readonly label: string;
  readonly mode: "open" | "copy" | "email";
  readonly value: string;
  readonly href?: string;
}

export interface CardItemOutput {
  readonly did: string;
  readonly slug: string;
  readonly name: string;
  readonly cardName: string;
  readonly handle: string;
  readonly bio: string;
  readonly hasAvatar: boolean;
  readonly hasGarden: boolean;
  readonly pending: boolean;
  readonly role: CardRoleBadge;
  readonly contacts: readonly SerializedContact[];
}

export interface CardListOutput {
  readonly me: string;
  readonly city?: string;
  readonly cityName: string;
  readonly closed: boolean;
  readonly cards: readonly CardItemOutput[];
}

export interface SetCardOutput {
  readonly did: string;
  readonly name: string;
  readonly bio: string;
  readonly contactCount: number;
  readonly hasAvatar: boolean;
  readonly pending: boolean;
}

export interface RemoveCardOutput {
  readonly removed: boolean;
  readonly did: string;
}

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

const cardItemSchema = s.object({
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
});

interface CardCommandArgs {
  readonly list: {
    readonly role?: CardRoleBadge;
    readonly search?: string;
    readonly limit?: number;
  };
  readonly get: {
    readonly person?: string;
  };
  readonly set: {
    readonly name?: string;
    readonly bio?: string;
    readonly contacts?: readonly SaveCardContactInput[];
    readonly avatarBytes?: Uint8Array;
    readonly avatarMime?: string;
    readonly clearAvatar?: boolean;
  };
  readonly remove: Readonly<Record<string, never>>;
}

interface CardCommandRet {
  readonly list: CardListOutput;
  readonly get: CardItemOutput;
  readonly set: SetCardOutput;
  readonly remove: RemoveCardOutput;
}

function serializeContact(c: ResolvedContact): SerializedContact {
  if (c.mode === "open") {
    return { kind: c.kind, label: c.label, mode: c.mode, value: c.display, href: c.href };
  }
  if (c.mode === "email") {
    return { kind: c.kind, label: c.label, mode: c.mode, value: c.email, href: c.href };
  }
  return { kind: c.kind, label: c.label, mode: c.mode, value: c.value };
}

function serializeProfile(profile: PersonCardProfile, peers: readonly string[]): CardItemOutput {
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

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function errorCodeOfMessage(msg: string): ActionErrorCode | undefined {
  if (msg.includes("Sign in first") || msg.includes("archived")) return "forbidden";
  if (msg.includes("Not in a city")) return "not_found";
  return undefined;
}

export function cardCommands(ops: CardCommandOps) {
  return defineCommands<CardCommandArgs, CardCommandRet>({
    list: {
      doc: "List public profile cards in the current city.",
      effect: "read",
      args: s.object({
        role: s.optional(s.doc(s.oneOf("coordinator", "curator", "resident", "visitor"), "Filter by city role")),
        search: s.optional(s.doc(s.string(256), "Filter cards by name, @handle, bio, or contact value")),
        limit: s.optional(s.doc(s.int(), "Maximum number of cards to return")),
      }),
      ret: s.object({
        me: s.string(),
        city: s.optional(s.string()),
        cityName: s.string(),
        closed: s.boolean(),
        cards: s.array(cardItemSchema),
      }),
      async run(args): Promise<ActionOutcome<CardListOutput>> {
        try {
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
          if (args.limit !== undefined) {
            items = items.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              me: snap.me,
              ...(snap.city !== null ? { city: snap.city } : {}),
              cityName: snap.cityName,
              closed: snap.closed,
              cards: items,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry card.list.");
        }
      },
    },
    get: {
      doc: "Show one person's profile card by @handle, u-code, or DID (defaults to the signed-in user).",
      effect: "read",
      args: s.object({
        person: s.optional(s.doc(s.text(256), "Person @handle, u-code, or DID (omit for own card)")),
      }),
      ret: cardItemSchema,
      errs: {
        forbidden: "Sign in first or pass --person to view someone else's card.",
        not_found: "No matching profile card was found.",
      },
      async run({ person }): Promise<ActionOutcome<CardItemOutput>> {
        try {
          const snap = await ops.readCards();
          const peers = Object.keys(snap.people);
          if (person === undefined || person.trim() === "") {
            if (snap.me === "") {
              return {
                ok: false,
                error: {
                  code: "forbidden",
                  retryable: false,
                  messageKey: "Sign in first.",
                  nextStep: "Sign in on this device or pass --person <@handle|did>.",
                },
              };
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
            return { ok: true, data: serializeProfile(own, peers) };
          }
          const found = resolveCardPerson(person, snap);
          if (!found) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "person",
                retryable: false,
                messageKey: "Card not found.",
                nextStep: "Run card.list to see available @handles and DIDs in this city.",
              },
            };
          }
          return { ok: true, data: serializeProfile(found, peers) };
        } catch (err) {
          return fail(err, "Check local device storage and retry card.get.");
        }
      },
    },
    set: {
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
      async run(args): Promise<ActionOutcome<SetCardOutput>> {
        try {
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
            ok: true,
            data: {
              did: updated.me,
              name: profile?.name ?? "",
              bio: profile?.bio ?? "",
              contactCount: profile?.contacts.length ?? 0,
              hasAvatar: Boolean(profile?.avatar),
              pending: profile?.pending ?? false,
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code = errorCodeOfMessage(msg);
          return fail(err, "Ensure you are signed in to an active city and retry card.set.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
    remove: {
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
      async run(): Promise<ActionOutcome<RemoveCardOutput>> {
        try {
          const result = await ops.removeCard();
          return { ok: true, data: result };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code = errorCodeOfMessage(msg);
          return fail(err, "Ensure you are signed in to an active city and retry card.remove.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
  });
}

export type CardCommands = ReturnType<typeof cardCommands>;
