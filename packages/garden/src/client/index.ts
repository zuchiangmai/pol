import { cell, type Source } from "@pol/app-kit/source";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { noGarden, type PersonFace, PersonPage, personAt } from "./person.tsx";

export const inject = ["slots", "layout"];

const KEY = "garden.person";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "garden.reader": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
}

export function apply(ctx: Context): void {
  const tOs = domain("os");
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const readers = cell(false);
  const readersNow = (): void => readers.set(ctx.slots.entriesOfSlot("garden.reader").length > 0);
  ctx.effect(() => ctx.slots.subscribe("garden.reader", readersNow), "garden.readers");
  readersNow();

  const tPassport = domain("pol-passport");
  const reserved = cell<{ readonly handle: string; readonly host: string; readonly label: string } | null>(null);
  const readHost = (): string => {
    const here = typeof location === "undefined" ? "" : location.origin;
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem("sibian:site") || "null") as { at?: unknown; canonical?: unknown } | null;
      if (saved && saved.at === here && typeof saved.canonical === "string" && /^https?:\/\/[^/?#\s]+$/.test(saved.canonical)) {
        return new URL(saved.canonical).host;
      }
    } catch {}
    return typeof location === "undefined" ? "zuzalu" : location.host || "zuzalu";
  };
  const bindPassportHeld = (): (() => void) | undefined => {
    const model = (ctx as { get(k: string): unknown }).get("model.passport") as
      | { readonly sources?: { readonly held?: Source<{ readonly handle: string } | null> } }
      | undefined;
    const held = model?.sources?.held;
    if (!held) return undefined;
    const syncHeld = (): void => {
      const snap = held.getSnapshot();
      reserved.set(
        snap
          ? {
              handle: snap.handle.toLowerCase(),
              host: readHost(),
              label: tPassport("Accept Invite"),
            }
          : null,
      );
    };
    syncHeld();
    return held.subscribe(syncHeld);
  };
  ctx.effect(() => {
    let stop = bindPassportHeld();
    const offSvc = ctx.on("internal/service", (svc) => {
      if (svc === "model.passport") {
        stop?.();
        stop = bindPassportHeld();
      }
    });
    const offLoc = ctx.on("locale/change", () => {
      stop?.();
      stop = bindPassportHeld();
    });
    return () => {
      offSvc();
      offLoc();
      stop?.();
    };
  }, "garden.reserved-invite");

  const face: PersonFace = {
    hooks: { words, readers, reserved },
    backLabel: () => tOs("Back to Home"),
    none: (name) => noGarden(name, tOs("Couldn’t find this garden."), { label: tOs("Back to Home"), go: () => ctx.layout.go("/") }),
    report: (err) => ctx.logger("garden").warn(err),
  };
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: KEY,
        locale: "pol-shell",
        children: { "garden.reader": { kind: "list", scope: "root" } },
        inject: () => face,
      },
      PersonPage,
    ),
  );
  ctx.layout.page({
    key: KEY,
    prefixes: ["/@"],
    title: (path) => `@${personAt(path.slice(2)).name}`,
    wide: true,
  });
}
