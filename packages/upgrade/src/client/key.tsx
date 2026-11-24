// 输入旧版的恢复密钥: the way in for someone whose browser no longer holds
// V0.2's keyring (another device, a cleared browser, another address). The
// field is a password field asking for the current password, so a password
// manager offers the entry V0.2 saved on this same domain. What is typed is
// handed to the model and wiped from the field; the view keeps none of it.

import { domain } from "@pol/locale/words";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import type { KeyRead } from "../guide.ts";
import { enter } from "./page.tsx";

const t = domain("pol-upgrade");
const tId = domain("pol-identity");
const tKernel = domain("kernel");

export interface KeyScreenProps {
  /** Reads what was typed (the model's `readKey`). */
  readonly read: (text: string) => Promise<KeyRead>;
  /** After a key was read: on to the identity it gave. */
  readonly found: () => void;
}

export function KeyScreen({ read, found }: KeyScreenProps): ReactNode {
  const field = useRef<HTMLInputElement | null>(null);
  const [refused, setRefused] = useState<"empty" | "wrong" | undefined>(undefined);
  const [shaking, setShaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const said = useId();

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const input = field.current;
    if (busy || !input) return;
    setBusy(true);
    try {
      const got = await read(input.value);
      if ("id" in got) {
        input.value = "";
        found();
        return;
      }
      setRefused(got.refused);
      if (got.refused === "wrong") setShaking(true);
      input.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="id-stack" noValidate onSubmit={(e) => void submit(e)}>
      <h2 {...enter(0)}>{t("输入旧版的恢复密钥")}</h2>
      <p {...enter(1, "upg-line")}>{t("旧版的恢复密钥以 sibian-key-1: 开头。")}</p>
      <div {...enter(2)}>
        {/* The box listens for the end of its own shake, so the next wrong key shakes again. */}
        <div className={shaking ? "upg-shake" : undefined} onAnimationEnd={() => setShaking(false)}>
          <input
            ref={field}
            className="upg-field"
            type="password"
            name="password"
            autoComplete="current-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label={t("旧版的恢复密钥")}
            aria-describedby={said}
            aria-invalid={refused !== undefined}
            onInput={() => setRefused(undefined)}
          />
        </div>
      </div>
      <p id={said} className="upg-said" role="alert">
        {refused === "empty" ? tKernel("请填入恢复密钥") : refused === "wrong" ? tKernel("恢复密钥有一位字符不正确，请核对") : ""}
      </p>
      <button type="submit" {...enter(3, "btn primary")} disabled={busy}>
        {tId("继续")}
      </button>
    </form>
  );
}
