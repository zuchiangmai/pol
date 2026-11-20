// 新建身份 (/new): a handle, then the identity (create.ts). Whether the handle
// is free is asked of the city a moment after the person stops typing; the
// button goes on only for a handle the city said is free. While the city
// cannot be asked the button stays off and says 要联网 (page.tsx needsCity):
// nothing is made without its name. A device that holds an identity with no
// name yet, left here part-way, only takes the name (继续).

import type { MainProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { MakeFailure, NameCheck, Person } from "../model.ts";
import { type Chrome, IdentityPage, type Net, type NetHooks, needsCity } from "./page.tsx";

/** How long after the last key the city is asked whether the handle is free. */
const ASK_MS = 350;

export interface CreateFace extends Chrome, Net {
  readonly hooks: { readonly person: Source<Person | undefined>; readonly ready: Source<boolean> } & NetHooks;
  /** Whether a handle has the form of one (2 to 32: lower-case letters, digits, -). */
  readonly isHandle: (name: string) => boolean;
  readonly check: (name: string) => Promise<NameCheck>;
  /** Makes the identity and takes the name; where to go next. Rejects with a MakeFailure. */
  readonly make: (name: string) => Promise<string>;
}

export type CreateProps = MainProps<CreateFace, "pol-identity">;
type T = CreateProps["t"];

/** What the line under the field says. */
type Said =
  | { readonly kind: "hint" }
  | { readonly kind: "form" }
  | { readonly kind: "taken" }
  | { readonly kind: "free" }
  | { readonly kind: "making" }
  | { readonly kind: "failed"; readonly failure: MakeFailure };

/** What the host said of a name the person asked for, in words that say what to do. */
function refused({ word, why }: MakeFailure, t: T): string {
  if (word === "deny") return t("这个句柄已被使用，请换一个。");
  if (word === "bad") return t("这个句柄不能使用，请换一个。");
  return t("没有取到句柄：{why}", { why });
}

function line(said: Said, t: T): { readonly text: string; readonly tone: string } {
  switch (said.kind) {
    case "hint":
      return { text: t("别人可以用句柄找到你。"), tone: "muted" };
    case "form":
      return { text: t("2 到 32 位：小写字母、数字、-"), tone: "muted" };
    case "taken":
      return { text: t("这个句柄已被使用，请换一个。"), tone: "muted" };
    case "free":
      return { text: t("可以使用"), tone: "id-ok" };
    case "making":
      return { text: t("正在建立…"), tone: "muted" };
    case "failed":
      return {
        text: said.failure.made ? refused(said.failure, t) : t("没有建成：{why}", { why: said.failure.why }),
        tone: "id-warn",
      };
  }
}

export function CreatePage(props: CreateProps): ReactNode {
  const { usePerson, useReady, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  const held = usePerson((p) => p !== undefined);
  return (
    <IdentityPage title={words.kernel("新建身份")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Form key={move} {...props} held={held} t={t} /> : null}
    </IdentityPage>
  );
}

function Form({
  held,
  isHandle,
  check,
  make,
  go,
  useLink,
  useRegistration,
  need,
  words,
  t,
}: CreateProps & { readonly held: boolean }): ReactNode {
  // The button needs the city's answer: off while the city cannot be reached, and it says so.
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const [name, setName] = useState("");
  const [said, setSaid] = useState<Said>({ kind: "hint" });
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(held);
  /** The handles the city said are free, as they were typed. */
  const free = useRef(new Set<string>());
  const field = useRef<HTMLInputElement>(null);
  const wanted = name.trim().toLowerCase();

  // Whether the handle is free is the city's to say, a moment after the last key; while it cannot be asked, the host
  // decides when the name is written.
  useEffect(() => {
    if (wanted === "" || !isHandle(wanted)) return;
    let live = true;
    const timer = setTimeout(() => {
      void check(wanted).then((answer) => {
        if (!live) return;
        if (answer === "taken") setSaid({ kind: "taken" });
        if (answer !== "free") return;
        free.current.add(wanted);
        setSaid({ kind: "free" });
        setOk(true);
      });
    }, ASK_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted, isHandle, check]);

  const typed = (value: string): void => {
    setName(value);
    setOk(false);
    const next = value.trim().toLowerCase();
    setSaid(next !== "" && !isHandle(next) ? { kind: "form" } : { kind: "hint" });
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (unregistered) return need();
    if (!free.current.has(wanted)) return;
    setOk(false);
    setBusy(true);
    setSaid({ kind: "making" });
    try {
      go(await make(wanted));
    } catch (err) {
      const failure = err as MakeFailure;
      setSaid({ kind: "failed", failure });
      setMade(failure.made);
      setBusy(false);
      free.current.delete(wanted);
      field.current?.focus();
    }
  };

  const { text, tone } = line(said, t);
  return (
    <form className="id-stack" onSubmit={(e) => void submit(e)}>
      <label htmlFor="new-handle">{t("句柄")}</label>
      <div className="id-name-field">
        <span>@</span>
        <input
          ref={field}
          id="new-handle"
          type="text"
          name="username"
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={t("例如 lin")}
          aria-label={t("句柄")}
          value={name}
          disabled={busy}
          onChange={(e) => typed(e.target.value)}
        />
      </div>
      <p className={tone} aria-live="polite">
        {text}
      </p>
      <button className="btn primary" type="submit" disabled={!ok || down}>
        {needsCity(made ? t("继续") : words.identity("新建"), down, words)}
      </button>
    </form>
  );
}
