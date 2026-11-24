// 名字: asked of someone who had no short name in V0.2, or whose old one the
// city could not give back (zumind 0161: every identity has a name in the
// city). The field is the one 新建身份 takes a handle with; whether the name is
// free is the city's to say, so what it refuses is said under the field.

import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { NameCheck } from "../model.ts";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

/** How long after the last key the city is asked whether the handle is free. */
const ASK_MS = 350;

export interface NameScreenProps {
  /** Gives the name (the model's `setName`): throws the sentence for a name that is not taken. */
  readonly give: (name: string) => Promise<void>;
  /** Checks whether a handle is free in the city now, as the person types. */
  readonly check?: (name: string) => Promise<NameCheck>;
  /** Why the last name the person tried was turned down, if the page opened on that refusal. */
  readonly refused?: "taken" | "bad";
  /** The name the city last turned down. */
  readonly tried?: string;
  readonly words: UpgradeWords;
}

export function NameScreen({ give, check, refused, tried, words }: NameScreenProps): ReactNode {
  const { id: tId, kernel: tKernel } = words;
  const field = useRef<HTMLInputElement | null>(null);
  const [said, setSaid] = useState(() =>
    refused === "bad" ? tId("这个句柄不能使用，请换一个。") : refused === "taken" ? tId("这个句柄已被使用，请换一个。") : "",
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
        ? tId("这个句柄已被使用，请换一个。")
        : checked === "bad"
          ? tId("2 到 32 位：小写字母、数字、-")
          : checked === "free"
            ? tId("可以使用")
            : tId("别人可以用句柄找到你。");
  const lineClass = invalid ? "upg-said" : checked === "free" ? "upg-line ok" : "upg-line";

  return (
    <form className="id-stack" noValidate onSubmit={(e) => void submit(e)}>
      <label htmlFor={id} {...enter(0)}>
        {tKernel("名字")}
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
          placeholder={tId("例如 lin")}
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
        {tId("继续")}
      </button>
    </form>
  );
}
