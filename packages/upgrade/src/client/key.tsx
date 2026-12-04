import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import type { KeyRead } from "../guide.ts";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

interface KeyScreenProps {
  readonly read: (text: string) => Promise<KeyRead>;
  readonly found: () => void;
  readonly words: UpgradeWords;
}

export function KeyScreen({ read, found, words }: KeyScreenProps): ReactNode {
  const { upgrade: t, id: tId, kernel: tKernel } = words;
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
      <h2 {...enter(0)}>{t("Enter your recovery key from the old version")}</h2>
      <p {...enter(1, "upg-line")}>{t("A recovery key from the old version starts with sibian-key-1:")}</p>
      <div {...enter(2)}>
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
            aria-label={t("Recovery key from the old version")}
            aria-describedby={said}
            aria-invalid={refused !== undefined}
            onInput={() => setRefused(undefined)}
          />
        </div>
      </div>
      <p id={said} className="upg-said" role="alert">
        {refused === "empty"
          ? tKernel("Enter your recovery key.")
          : refused === "wrong"
            ? tKernel("One character in the recovery key is wrong. Check it.")
            : ""}
      </p>
      <button type="submit" {...enter(3, "btn primary")} disabled={busy}>
        {tId("Continue")}
      </button>
    </form>
  );
}
