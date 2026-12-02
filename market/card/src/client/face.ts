import type { EntryProps, MainProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type {} from "@pol/ui-identity/client";
import type { CardSnap, ContactKind, PersonCardProfile, SaveCardInput } from "../model.ts";
import type { CardStoreProps } from "./store.ts";

/** Name lookup mirror fed by `ctx.names`. */
export interface Names {
  of(did: string): string;
  handle(did: string): string | undefined;
}

/** Shared sheet overlay state for `@pol-market/card`. */
export interface CardOverlayState {
  readonly viewingDid: string | null;
  readonly editing: boolean;
}

/** Injected face shared by `@pol-market/card` client slots. */
export interface CardFace {
  readonly hooks: {
    readonly cards: Source<CardSnap>;
    readonly names: Source<Names>;
    readonly overlay: Source<CardOverlayState>;
  };
  readonly openCard: (did: string) => void;
  readonly openEditor: () => void;
  readonly closeOverlay: () => void;
  readonly saveCard: (input: SaveCardInput) => Promise<boolean>;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly readAvatar: (file: File) => Promise<{ readonly bytes: Uint8Array; readonly mime: string }>;
}

/** Props passed to the standalone `/card` page registered in `main`. */
export type CardPageProps = MainProps<CardFace, "card"> & CardStoreProps;

/** Props passed to the single `CardOverlay` entry registered in `"shell.overlay"`. */
export type CardOverlayProps = EntryProps<"shell.overlay", CardFace, "card.sections", "card">;

/** Props passed to `"app-hall.card"` inside Identity Settings. */
export type HallCardProps = EntryProps<"app-hall.card", CardFace, never, "card">;

/** Props passed to `"events.person"` on Event Public and Manage pages. */
export type EventPersonProps = EntryProps<"events.person", CardFace, never, "card">;

/** Props passed to `"garden.card"` on `/@handle` pages. */
export type GardenCardProps = EntryProps<"garden.card", CardFace, never, "card">;

export type T = CardPageProps["t"];

export const CONTACT_ORDER: readonly ContactKind[] = [
  "telegram",
  "wechat",
  "x",
  "email",
  "whatsapp",
  "discord",
  "signal",
  "github",
  "website",
  "other",
];

/** Localized display title for a contact channel kind. */
export function channelLabel(kind: ContactKind, t: T): string {
  switch (kind) {
    case "telegram":
      return "Telegram";
    case "wechat":
      return t("微信");
    case "x":
      return "X";
    case "email":
      return t("邮箱");
    case "whatsapp":
      return "WhatsApp";
    case "discord":
      return "Discord";
    case "signal":
      return "Signal";
    case "github":
      return "GitHub";
    case "website":
      return t("个人网站");
    case "other":
      return t("其他");
  }
}

/** Compact micro-tag text shown on inline organizer/speaker rows. */
export function channelShortLabel(kind: ContactKind, t: T): string {
  switch (kind) {
    case "telegram":
      return "TG";
    case "wechat":
      return t("微信");
    case "x":
      return "X";
    case "email":
      return t("邮箱");
    case "whatsapp":
      return "WA";
    case "discord":
      return "Discord";
    case "signal":
      return "Signal";
    case "github":
      return "GitHub";
    case "website":
      return t("网站");
    case "other":
      return t("链接");
  }
}

/** Smart placeholder hint for each contact channel in the Namecard editor. */
export function channelPlaceholder(kind: ContactKind, t: T): string {
  switch (kind) {
    case "telegram":
      return t("@username 或 t.me/…");
    case "wechat":
      return t("微信号（点击即复制）");
    case "x":
      return t("@handle 或 x.com/…");
    case "email":
      return "name@example.com";
    case "whatsapp":
      return t("+66… 或 wa.me/…");
    case "discord":
      return t("用户名或邀请链接");
    case "signal":
      return t("用户名或 signal.me/…");
    case "github":
      return t("用户名或 github.com/…");
    case "website":
      return "https://example.com";
    case "other":
      return t("链接或账号");
  }
}

/** Whether a contact channel defaults to one-click copy vs opening a link. */
export function isCopyFirstChannel(kind: ContactKind): boolean {
  return kind === "wechat" || kind === "email" || kind === "discord" || kind === "signal";
}

/** Localized standing badge label for a city role. */
export function roleBadgeText(role: PersonCardProfile["role"], t: T): string {
  switch (role) {
    case "coordinator":
      return t("协调者");
    case "curator":
      return t("策展人");
    case "resident":
      return t("居民");
    case "visitor":
      return "";
  }
}
