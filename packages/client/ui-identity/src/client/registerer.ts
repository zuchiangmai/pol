// When to ask the person for their recovery key, and the sheet's actions
// (register.tsx): the directory does not have the identity on this device and
// the device cannot put it back alone (the kernel's ctx.registration,
// packages/device registration.ts).
//
// - The sheet opens by itself once, when the kernel finds the identity
//   missing. Closed with 以后, it does not open by itself again while this
//   page lives; 身份未注册 beside the city's name stays, and a press on it,
//   or on anything that needs the city's answer, opens it again (the
//   kernel's registration/needed).
// - 重新注册 hands the kernel the key; what the kernel throws is said in the
//   person's words on the sheet. A text that is no recovery key is the same
//   sentence as a key of another identity.
// - Registered by another way meanwhile (another device of theirs, or the
//   directory has it again): the sheet goes.

import { refusal } from "@pol/app-kit";
import { cell } from "@pol/app-kit/source";
import type {} from "@pol/device";
import type {} from "@pol/ui";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { NO_MATCH, readRecoveryKey } from "../recovery.ts";
import type { Words } from "./page.tsx";
import { RegisterAgain, type RegisterFace, type Registering } from "./register.tsx";

export function registerWhenMissing(ctx: Context, words: Words): void {
  const registration = ctx.registration;
  const did = (): string | undefined => ctx.get("keys")?.did();
  const closed = (): Registering => ({ open: false, busy: false, error: undefined, did: did() });
  const registering = cell<Registering>(closed());
  /** 以后 was pressed: not again by itself while this page lives. */
  let later = false;

  const show = (error?: string): void => registering.set({ open: true, busy: false, error, did: did() });
  const follow = (): void => {
    const now = registering.getSnapshot();
    if (registration.status().state === "unregistered") {
      if (!later && !now.open) show();
    } else if (now.open && !now.busy) registering.set(closed());
  };
  ctx.on("registration/status", follow);
  ctx.on("registration/needed", () => {
    if (!registering.getSnapshot().open) show();
  });
  ctx.effect(() => () => registering.set(closed()), "ui-identity.register");
  follow();

  // What the kernel throws is in source words; the sheet shows it in the person's.
  const said = withSaid(
    {
      async register(text: string): Promise<void> {
        const key = readRecoveryKey(text);
        if (!key) throw refusal(NO_MATCH);
        await registration.register(key);
      },
    },
    "pol-shell",
  );
  const face: RegisterFace = {
    hooks: { registering },
    words,
    register(text) {
      registering.set({ open: true, busy: true, error: undefined, did: did() });
      said.register(text).then(
        () => registering.set(closed()),
        (err: unknown) => show(err instanceof Error ? err.message : String(err)),
      );
    },
    later() {
      later = true;
      registering.set(closed());
    },
  };
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.register", locale: "pol-identity", inject: () => face }, RegisterAgain),
  );
}
