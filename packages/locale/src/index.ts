import { cell } from "@pol/contract/source";
import type { Context } from "cordis";
import { onWordsChange, type Values, WORDS_EVENT } from "./locale/i18n.ts";
import { bootL10n } from "./locale/l10n/load.ts";
import { VERSION } from "./version.ts";
import { appWords } from "./words.ts";

/** A translate function handed to an entry by `ctx.locale.bind(ns)`. */
export type Translate = (key: string, params?: Values) => string;

/** The locale face installed on dsh's slot registry (`ctx.slots.installLocale`). */
export interface LocaleFace {
  getSnapshot(): { readonly revision: number };
  subscribe(listener: () => void): () => void;
  bind(ns: string): Translate;
}

interface SlotsLocaleHost {
  installLocale(face: LocaleFace): void;
}

declare module "cordis" {
  interface Context {
    locale: LocaleFace;
  }
  interface Events {
    "locale/change"(revision: number): void;
  }
}

export const name = "locale";
export const inject = ["slots"];
export const about = { title: "Language", summary: "Interface text in your chosen language", version: VERSION };

const WORDS = WORDS_EVENT;

export function apply(ctx: Context): void {
  const words = cell({ revision: 0 });
  const face: LocaleFace = { getSnapshot: words.getSnapshot, subscribe: words.subscribe, bind: appWords };
  const changed = (): void => {
    const revision = words.getSnapshot().revision + 1;
    words.set({ revision });
    ctx.emit("locale/change", revision);
  };
  ctx.effect(() => {
    if (typeof globalThis.addEventListener === "function") {
      globalThis.addEventListener(WORDS, changed);
      return () => globalThis.removeEventListener?.(WORDS, changed);
    }
    return onWordsChange(changed);
  }, "locale.words");
  ctx.provide("locale", face);
  (ctx.get("slots") as SlotsLocaleHost).installLocale(face);
  bootL10n().catch((err: unknown) => ctx.logger("locale").warn(err));
}
