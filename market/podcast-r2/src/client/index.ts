import type { ActionOutcome } from "@pol/app-kit";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { R2Transport } from "../model.ts";
import { type R2Face, R2HostPanel, R2Page, r2UiStore } from "./panel.tsx";

export const inject = ["slots", "model.podcast-r2"];

async function unwrap<T>(call: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await call;
  if (res.ok) return res.data;
  throw new Error(res.error.messageKey);
}

export function apply(ctx: Context): void {
  const model = ctx["model.podcast-r2"];
  const cmds = bindCommands(model.commands, "podcast-r2");
  const browserTransport: R2Transport = (url, init) =>
    globalThis.fetch(url, {
      ...(init?.method ? { method: init.method } : {}),
      ...(init?.headers ? { headers: init.headers } : {}),
      ...(init?.body ? { body: init.body } : {}),
    });

  ctx.effect(() => model.attachTransport(browserTransport), "podcast-r2.transport");

  const copy = async (text: string): Promise<boolean> => {
    try {
      await globalThis.navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const face = (): R2Face => ({
    hooks: model.sources,
    saveConfig: async (input) => {
      await unwrap(cmds.configure(input));
      return model.sources.config.getSnapshot();
    },
    rotateVaultKey: async () => (await unwrap(cmds.rotateVaultKey())).vaultKeyHex,
    pushToR2: async (draftId?: string) => {
      const res = await unwrap(cmds.push(draftId ? { draftId } : {}));
      return { feedUrl: res.feedUrl, encryptedTracks: res.encryptedTracks };
    },
    copy,
  });

  const mainStore = r2UiStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: "podcast-r2",
        locale: "podcast-r2",
        store: mainStore,
        inject: face,
      },
      R2Page,
    ),
  );
  const hostStore = r2UiStore();
  ctx.slots.inject("podcast.host", () =>
    ctx.slots.register(
      {
        name: "podcast.host",
        id: "podcast-r2",
        locale: "podcast-r2",
        store: hostStore,
        inject: face,
      },
      R2HostPanel,
    ),
  );
}
