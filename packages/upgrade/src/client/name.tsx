// 名字: asked of someone who had no short name in V0.2, or whose old one the
// city could not give back (zumind 0161: every identity has a name in the
// city). The field is the one 新建身份 takes a handle with; whether the name is
// free is the city's to say, so what it refuses is said under the field.

import { domain } from "@pol/ui/words";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { enter } from "./page.tsx";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export interface NameScreenProps {
  /** Gives the name (the model's `setName`): throws the sentence for a name that is not taken. */
  readonly give: (name: string) => Promise<void>;
}

export function NameScreen({ give }: NameScreenProps): ReactNode {
  const field = useRef<HTMLInputElement | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const input = field.current;
    if (busy || !input) return;
    setBusy(true);
    setSaid("");
    try {
      await give(input.value);
    } catch (err) {
      setSaid(err instanceof Error ? err.message : String(err));
      input.focus();
    } finally {
      setBusy(false);
    }
  };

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
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={tId("例如 lin")}
          aria-describedby={`${id}-said`}
          aria-invalid={said !== ""}
          onInput={() => setSaid("")}
        />
      </div>
      <p id={`${id}-said`} className={said === "" ? "upg-line" : "upg-said"} aria-live="polite">
        {said === "" ? tId("别人可以用句柄找到你。") : said}
      </p>
      <button type="submit" {...enter(2, "btn primary")} disabled={busy}>
        {tId("继续")}
      </button>
    </form>
  );
}
