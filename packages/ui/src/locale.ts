// The person's words, as dsh's `locale` row gives them (ARCHITECTURE.md
// "React 层"): `ctx.locale` binds a domain to its translate function, and its
// revision moves, with a `locale/change` event, whenever the words change. It
// is dsh's registry's locale face, so an entry registered with
// `locale: "<domain>"` gets that domain's `t` (falling back, as dsh's does, to
// the shared common words: V0.2's "os"), and a new one when the words change.
// The words are V0.2's language packs (locale/i18n.js `domain`, fifteen
// languages by domain and source sentence), loaded here.

import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { Context } from "cordis";
import type { LocaleFace } from "./dsh.ts";
import { domain, format, SOURCE } from "./locale/i18n.js";
import { bootL10n } from "./locale/l10n/load.js";
import { VERSION } from "./version.ts";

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

/** The event V0.2's i18n.js sends when the words in use change: the packs arrived, or another language was picked. */
const WORDS = "sibian:l10n";

/** V0.2's shared words, the domain its parts and its os said things in: pol's `common` vocabulary, as dsh's is. */
const COMMON = "os";

/**
 * A domain's translate function as dsh hands one to an entry (`t`): the domain's own words, else the shared common
 * vocabulary's (dsh's LocaleNamespaceMap `common`), else the source sentence.
 */
function bind(ns: string): ReturnType<LocaleFace["bind"]> {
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
  const words = createSnapshotStore({ revision: 0 }, { flush: "sync" });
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
  ctx.slots.installLocale(face);
  bootL10n().catch((err: unknown) => ctx.logger("locale").warn(err));
}
