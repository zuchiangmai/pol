import {
  type AppContext,
  buildCardLink,
  type CardAvatar,
  type CardLink,
  Cards,
  derive,
  localReady,
  type PAGE_SERVICES,
  refusal,
} from "@pol/app-kit";
import type { CityView } from "@pol/device";
import { cardCommands } from "./commands.ts";
import type { CardModel, CardRoleBadge, CardSnap, PersonCardProfile, SaveCardInput } from "./model.ts";
import { cardBookUnit } from "./units.ts";

export type CardCtx = AppContext<(typeof PAGE_SERVICES)[number] | "files">;

const MAX_NAME = 40;
const MAX_BIO = 240;
const MAX_CONTACTS = 8;

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function roleOf(view: CityView, did: string): CardRoleBadge {
  if (view.holders.coordinator.includes(did)) return "coordinator";
  if (view.holders.curator.includes(did)) return "curator";
  if (view.residents.includes(did)) return "resident";
  return "visitor";
}

function keepPeople(
  was: Readonly<Record<string, PersonCardProfile>>,
  next: Readonly<Record<string, PersonCardProfile>>,
): Readonly<Record<string, PersonCardProfile>> {
  const nextKeys = Object.keys(next);
  const wasKeys = Object.keys(was);
  let changed = nextKeys.length !== wasKeys.length;
  const out: Record<string, PersonCardProfile> = {};
  for (const did of nextKeys) {
    const item = next[did];
    if (!item) continue;
    const prev = was[did];
    if (prev && sameJson(prev, item)) {
      out[did] = prev;
    } else {
      out[did] = item;
      changed = true;
    }
  }
  return changed ? out : was;
}

export function cardOf(ctx: CardCtx): CardModel {
  const initialCity = ctx.city.now();
  const slice = ctx.projections.register(cardBookUnit(initialCity.did));
  void ctx.city.refresh().catch(() => undefined);

  let lastSnap: CardSnap = {
    me: initialCity.me ?? "",
    city: initialCity.did === "" ? null : initialCity.did,
    cityName: initialCity.label,
    closed: initialCity.closed !== undefined,
    people: {},
  };

  const cards = derive([slice, slice.status, ctx.city.source], (book, status, view): CardSnap => {
    const me = view.me ?? "";
    const nextPeople: Record<string, PersonCardProfile> = {};
    if (status.ready) {
      for (const [did, entry] of book.people) {
        nextPeople[did] = {
          did: entry.did,
          name: entry.name,
          cardName: entry.cardName,
          handle: entry.handle,
          bio: entry.bio,
          ...(entry.avatar ? { avatar: entry.avatar } : {}),
          links: entry.links,
          contacts: entry.contacts,
          hasGarden: entry.hasGarden,
          pending: entry.pending,
          role: roleOf(view, did),
        };
      }
    } else {
      for (const [did, prev] of Object.entries(lastSnap.people)) {
        nextPeople[did] = { ...prev, role: roleOf(view, did) };
      }
    }
    if (me !== "" && !nextPeople[me]) {
      nextPeople[me] = {
        did: me,
        name: "",
        cardName: "",
        handle: "",
        bio: "",
        links: [],
        contacts: [],
        hasGarden: false,
        pending: false,
        role: roleOf(view, me),
      };
    }
    const people = keepPeople(lastSnap.people, nextPeople);
    const next: CardSnap = {
      me,
      city: view.did === "" ? null : view.did,
      cityName: view.label,
      closed: view.closed !== undefined,
      people,
    };
    if (
      next.me !== lastSnap.me ||
      next.city !== lastSnap.city ||
      next.cityName !== lastSnap.cityName ||
      next.closed !== lastSnap.closed ||
      next.people !== lastSnap.people
    ) {
      lastSnap = next;
    }
    return lastSnap;
  });

  const saveCard = async (input: SaveCardInput): Promise<void> => {
    const view = ctx.city.now();
    const me = view.me ?? "";
    if (me === "") throw refusal("Sign in first.");
    if (view.did === "") throw refusal("Not in a city right now.");
    if (view.closed !== undefined) throw refusal("This city has been archived.");

    const existing = await Cards.list(ctx.store, { to: view.did, by: me, key: "card" });
    const had = existing.find((c) => c.by === me && c.key === "card")?.body;
    await localReady(slice);
    const myHandle = cards.getSnapshot().people[me]?.handle ?? "";
    const cleanName = input.name.trim().replace(/\s+/g, " ").slice(0, MAX_NAME);
    const name = cleanName || myHandle || had?.name?.trim() || me.slice(-6);
    const bio = input.bio.trim().slice(0, MAX_BIO);

    const links: CardLink[] = [];
    for (const row of input.contacts.slice(0, MAX_CONTACTS)) {
      const built = buildCardLink(row.kind, row.value, row.label);
      if (built) links.push(built);
    }

    let avatar: CardAvatar | undefined;
    if (input.avatar && typeof input.avatar === "object") {
      const kept = await ctx.files.put(input.avatar.bytes, input.avatar.mime);
      avatar = {
        file: {
          hash: kept.cid,
          mime: kept.type,
          size: kept.size,
          blob: kept.ref,
        },
      };
    } else if (input.avatar === "clear") {
      avatar = undefined;
    } else {
      avatar = had?.avatar;
    }

    await Cards.put(ctx.store, {
      key: "card",
      to: view.did,
      body: {
        name,
        bio,
        links,
        ...(avatar ? { avatar } : {}),
        ...(had?.direction ? { direction: had.direction } : {}),
      },
    });
    await localReady(slice);
  };

  const removeCard = async (): Promise<{ readonly removed: boolean; readonly did: string }> => {
    const view = ctx.city.now();
    const me = view.me ?? "";
    if (me === "") throw refusal("Sign in first.");
    if (view.did === "") throw refusal("Not in a city right now.");
    if (view.closed !== undefined) throw refusal("This city has been archived.");
    await Cards.remove(ctx.store, { key: "card", to: view.did });
    await localReady(slice);
    return { removed: true, did: me };
  };

  const commands = cardCommands({
    async readCards(): Promise<CardSnap> {
      await localReady(slice);
      return cards.getSnapshot();
    },
    saveCard,
    removeCard,
  });

  return {
    sources: { cards },
    commands,
    saveCard,
  };
}
