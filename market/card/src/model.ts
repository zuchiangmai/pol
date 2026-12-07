import type { CardAvatar, CardLink, CardSectionOwner, ContactKind, EventPersonOwner, Model, ResolvedContact, Source } from "@pol/app-kit";
import type { CardCommands } from "./commands.ts";

export type { CardAvatar, CardLink, ContactKind, ResolvedContact };

export type CardRoleBadge = "coordinator" | "curator" | "resident" | "visitor";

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

export interface CardSnap {
  readonly me: string;
  readonly city: string | null;
  readonly cityName: string;
  readonly closed: boolean;
  readonly people: Readonly<Record<string, PersonCardProfile>>;
}

export interface SaveCardContactInput {
  readonly kind: ContactKind;
  readonly value: string;
  readonly label?: string;
}

export interface SaveCardAvatarInput {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export interface SaveCardInput {
  readonly name: string;
  readonly bio: string;
  readonly contacts: readonly SaveCardContactInput[];
  readonly avatar?: SaveCardAvatarInput | "keep" | "clear";
}

export interface CardModel extends Model {
  readonly sources: {
    readonly cards: Source<CardSnap>;
  };
  readonly commands: CardCommands;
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

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "card.sections": { kind: "list"; scope: "root"; owner: CardSectionOwner };
    "events.person": { kind: "list"; scope: "root"; owner: EventPersonOwner };
    "garden.card": { kind: "list"; scope: "root"; owner: GardenCardOwner };
  }
}
