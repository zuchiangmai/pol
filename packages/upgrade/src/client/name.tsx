import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { NameCheck } from "../model.ts";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

const ASK_MS = 350;

interface NameScreenProps {
  readonly give: (name: string) => Promise<void>;
  readonly check?: (name: string) => Promise<NameCheck>;
  readonly refused?: "taken" | "bad";
  readonly tried?: string;
  readonly words: UpgradeWords;
}

export function NameScreen({ give, check, refused, tried, words }: NameScreenProps): ReactNode {
  const { id: tId, kernel: tKernel } = words;
  const field = useRef<HTMLInputElement | null>(null);
  const [said, setSaid] = useState(() =>
    refused === "bad"
      ? tId("This handle can't be used. Choose another.")
      : refused === "taken"
        ? tId("This handle is taken. Choose another.")
        : "",
  );
  const [typed, setTyped] = useState("");
  const [checked, setChecked] = useState<"idle" | "free" | "taken" | "bad">("idle");
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    const wanted = typed.trim().toLowerCase();
    if (busy || !check || wanted === "") return;
    let live = true;
    const timer = setTimeout(() => {
      void check(wanted).then(
        (answer) => {
          if (!live) return;
          if (answer === "free" || answer === "taken" || answer === "bad") setChecked(answer);
        },
        () => undefined,
      );
    }, ASK_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typed, busy, check]);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const input = field.current;
    if (busy || !input) return;
    setBusy(true);
    setSaid("");
    setChecked("idle");
    try {
      await give(input.value);
    } catch (err) {
      setSaid(err instanceof Error ? err.message : String(err));
      input.focus();
    } finally {
      setBusy(false);
    }
  };

  const invalid = said !== "" || checked === "taken" || checked === "bad";
  const lineText =
    said !== ""
      ? said
      : checked === "taken"
        ? tId("This handle is taken. Choose another.")
        : checked === "bad"
          ? tId("2 to 32 characters: lowercase letters, numbers and hyphens")
          : checked === "free"
            ? tId("Available")
            : tId("Others can find you by your handle.");
  const lineClass = invalid ? "upg-said" : checked === "free" ? "upg-line ok" : "upg-line";

  return (
    <form className="id-stack" noValidate onSubmit={(e) => void submit(e)}>
      <label htmlFor={id} {...enter(0)}>
        {tKernel("Name")}
      </label>
      <div {...enter(1, "id-name-field")}>
        <span>@</span>
        <input
          ref={field}
          id={id}
          type="text"
          name="username"
          defaultValue={refused ? (tried ?? "") : ""}
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={tId("For example, lin")}
          aria-describedby={`${id}-said`}
          aria-invalid={invalid}
          onInput={(e) => {
            setTyped(e.currentTarget.value);
            setSaid("");
            setChecked("idle");
          }}
        />
      </div>
      <p id={`${id}-said`} className={lineClass} aria-live="polite">
        {lineText}
      </p>
      <button type="submit" {...enter(2, "btn primary")} disabled={busy}>
        {tId("Continue")}
      </button>
    </form>
  );
}
