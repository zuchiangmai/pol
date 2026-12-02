import type { CardAvatar, CardLink, CardSectionOwner, ContactKind, EventPersonOwner, Model, ResolvedContact, Source } from "@pol/app-kit";

export type { CardAvatar, CardLink, ContactKind, ResolvedContact };

/** Role badge shown on a person's Namecard in this city. */
export type CardRoleBadge = "coordinator" | "curator" | "resident" | "visitor";

/** Enriched person Namecard profile combining `site/card`, `garden/name`, `site/index`, and city standing. */
export interface PersonCardProfile {
  readonly did: string;
  readonly name: string;
  readonly cardName: string;
  readonly handle: string;
  readonly bio: string;
  readonly avatar?: CardAvatar | undefined;
  readonly links: readonly CardLink[];
  readonly contacts: readonly ResolvedContact[];
  readonly hasGarden: boolean;
  readonly pending: boolean;
  readonly role: CardRoleBadge;
}

/** Reactive snapshot exposed by `CardModel.sources.cards`. */
export interface CardSnap {
  readonly me: string;
  readonly city: string | null;
  readonly cityName: string;
  readonly closed: boolean;
  readonly people: Readonly<Record<string, PersonCardProfile>>;
}

interface SaveCardContactInput {
  readonly kind: ContactKind;
  readonly value: string;
  readonly label?: string;
}

/** Uploaded avatar bytes passed to `CardModel.saveCard`. */
export interface SaveCardAvatarInput {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

/** Payload passed to `CardModel.saveCard`. */
export interface SaveCardInput {
  readonly name: string;
  readonly bio: string;
  readonly contacts: readonly SaveCardContactInput[];
  readonly avatar?: SaveCardAvatarInput | "keep" | "clear";
}

/** Object-layer model exposed by `@pol-market/card`. */
export interface CardModel extends Model {
  readonly sources: {
    readonly cards: Source<CardSnap>;
  };
  saveCard(input: SaveCardInput): Promise<void>;
}

interface GardenCardOwner {
  readonly did: string;
}

declare module "cordis" {
  interface Context {
    "model.card": CardModel;
  }
}

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "card.sections": { kind: "list"; scope: "root"; owner: CardSectionOwner };
    "events.person": { kind: "list"; scope: "root"; owner: EventPersonOwner };
    "garden.card": { kind: "list"; scope: "root"; owner: GardenCardOwner };
  }
}
