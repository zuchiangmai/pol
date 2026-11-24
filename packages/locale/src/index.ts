// The person's words, as dsh's `locale` row gives them: `ctx.locale` binds a
// domain to its translate function, and its revision moves, with a
// `locale/change` event, whenever the words change. It installs itself as the
// slot registry's locale face, so an entry registered with `locale: "<domain>"`
// gets that domain's `t` (falling back to V0.2's shared "os" domain) and a new
// one when the words change.

import { cell } from "@pol/contract/source";
import type { Context } from "cordis";
import { domain, format, SOURCE, type Values, WORDS_EVENT } from "./locale/i18n.js";
import { bootL10n } from "./locale/l10n/load.js";
import { VERSION } from "./version.ts";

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
    /** The words changed: the language packs arrived, or the person picked another language. */
    "locale/change"(revision: number): void;
  }
}

export const name = "locale";
export const inject = ["slots"];
export const about = { title: "语言", summary: "界面的文字，按人选的语言", version: VERSION };

/** The event i18n.js sends when the words in use change: the packs arrived, or another language was picked. */
const WORDS = WORDS_EVENT;

/** V0.2's shared words, the domain its parts and its os said things in: pol's `common` vocabulary, as dsh's is. */
const COMMON = "os";

/**
 * A domain's translate function as dsh hands one to an entry (`t`): the domain's own words, else the shared common
 * vocabulary's (dsh's LocaleNamespaceMap `common`), else the source sentence.
 */
function bind(ns: string): Translate {
  const own = domain(ns);
  if (ns === COMMON) return own;
  const common = domain(COMMON);
  return (key, params) => {
    const said = own(key, params);
    let plain: string;
    try {
      plain = format(key, params, SOURCE);
    } catch {
      plain = key;
    }
    return said !== plain ? said : common(key, params);
  };
}

export function apply(ctx: Context): void {
  const words = cell({ revision: 0 });
  const face: LocaleFace = { getSnapshot: words.getSnapshot, subscribe: words.subscribe, bind };
  const changed = (): void => {
    const revision = words.getSnapshot().revision + 1;
    words.set({ revision });
    ctx.emit("locale/change", revision);
  };
  ctx.effect(() => {
    globalThis.addEventListener?.(WORDS, changed);
    return () => globalThis.removeEventListener?.(WORDS, changed);
  }, "locale.words");
  ctx.provide("locale", face);
  (ctx.get("slots") as SlotsLocaleHost).installLocale(face);
  bootL10n().catch((err: unknown) => ctx.logger("locale").warn(err));
}
