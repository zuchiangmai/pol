import type { MainProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { MakePhase } from "../create.ts";
import type { MakeFailure, NameCheck, Person } from "../model.ts";
import { enter, type Row, Rows, Stages, stageNames, WhoCard } from "./journey.tsx";
import { type Chrome, EmbeddedNote, IdentityPage, type Net, type NetHooks, needsCity } from "./page.tsx";

const ASK_MS = 350;

export interface CreateFace extends Chrome, Net {
  readonly hooks: {
    readonly person: Source<Person | undefined>;
    readonly ready: Source<boolean>;
    /** The name a reserved visa held here keeps for the person; empty when none does. It is taken as it is. */
    readonly reserved: Source<string>;
    /** The name on the card of the reserved visa's garden; empty when it has none. */
    readonly reservedCard: Source<string>;
  } & NetHooks;
  /** Whether a handle has the form of one (2 to 32: lower-case letters, digits, -). */
  readonly isHandle: (name: string) => boolean;
  readonly check: (name: string, adding?: boolean) => Promise<NameCheck>;
  /** Makes the identity and takes the name; where to go next. Rejects with a MakeFailure. */
  readonly make: (name: string, progress?: (phase: MakePhase) => void, adding?: boolean, nickname?: string) => Promise<string>;
  /** Moves into the newly created identity's space (reloading on a browser when switching accounts). */
  readonly enter?: (address: string) => void;
}

export type CreateProps = MainProps<CreateFace, "pol-identity">;
type T = CreateProps["t"];

type Said =
  | { readonly kind: "hint" }
  | { readonly kind: "checking" }
  | { readonly kind: "offline" }
  | { readonly kind: "form" }
  | { readonly kind: "taken" }
  | { readonly kind: "free" }
  | { readonly kind: "making" }
  | { readonly kind: "failed"; readonly failure: MakeFailure };

function refused({ word, why }: MakeFailure, t: T): string {
  if (word === "deny") return t("This name is taken. Choose another one.");
  if (word === "bad") return t("This name can’t be used. Choose another one.");
  return t("Couldn’t claim this name: {why}", { why });
}

function line(said: Said, t: T): { readonly text: string; readonly tone: string } {
  switch (said.kind) {
    case "hint":
      return { text: t("2 to 32 characters: lowercase letters, numbers and hyphens"), tone: "muted" };
    case "checking":
      return { text: t("Checking…"), tone: "muted" };
    case "offline":
      return { text: t("Cannot reach this city right now; will check automatically once back online"), tone: "muted" };
    case "form":
      return { text: t("2 to 32 characters: lowercase letters, numbers and hyphens"), tone: "id-warn" };
    case "taken":
      return { text: t("This name is taken. Choose another one."), tone: "muted" };
    case "free":
      return { text: t("Available"), tone: "id-ok" };
    case "making":
      return { text: t("Creating…"), tone: "muted" };
    case "failed":
      return {
        text: said.failure.made ? refused(said.failure, t) : t("Couldn’t create it: {why}", { why: said.failure.why }),
        tone: "id-warn",
      };
  }
}

export function CreatePage(props: CreateProps): ReactNode {
  const { usePerson, useReady, usePanelInfo, renderFactorySlot, back, t } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  const search = usePanelInfo((info) => info.search);
  const adding = new URLSearchParams(search).get("add") === "1";
  const held = usePerson((p) => !adding && p !== undefined && p.recovery === "unsaved" && p.name === null);
  const heldDid = usePerson((p) => (!adding ? p?.did : undefined));
  return (
    <IdentityPage title={t("Sign Up")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Form key={move} {...props} held={held} heldDid={heldDid} adding={adding} t={t} /> : null}
    </IdentityPage>
  );
}

const SHOWN_MS = 700;

function Form({
  held,
  heldDid,
  adding,
  embedded,
  isHandle,
  check,
  make,
  enter: enterNext,
  go,
  useLink,
  useRegistration,
  useReserved,
  useReservedCard,
  need,
  words,
  t,
}: CreateProps & { readonly held: boolean; readonly heldDid: string | undefined; readonly adding: boolean }): ReactNode {
  const link = useLink((l) => l);
  const down = link === "down";
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const reserved = useReserved((r) => r);
  const reservedCard = useReservedCard((r) => r);
  const [name, setName] = useState("");
  const [nickname, setNickname] = useState(reservedCard);
  const prefilled = useRef(reservedCard !== "");
  useEffect(() => {
    if (prefilled.current || reservedCard === "") return;
    prefilled.current = true;
    setNickname((was) => (was === "" ? reservedCard : was));
  }, [reservedCard]);
  const [said, setSaid] = useState<Said>({ kind: "hint" });
  const [ok, setOk] = useState(false);
  const [made, setMade] = useState(held);
  const [mark] = useState(heldDid ?? "");
  const [making, setMaking] = useState<{ readonly phase: MakePhase | "done"; readonly keys: boolean; readonly next?: string }>();
  const free = useRef(new Set<string>());
  const field = useRef<HTMLInputElement>(null);
  const wanted = (reserved !== "" ? reserved : name).trim().toLowerCase();

  useEffect(() => {
    if (wanted === "" || !isHandle(wanted) || free.current.has(wanted)) return;
    if (link === "down") {
      setSaid({ kind: "offline" });
      return;
    }
    setSaid((prev) => (prev.kind === "offline" ? { kind: "checking" } : prev));
    let live = true;
    const timer = setTimeout(() => {
      void check(wanted, adding).then((answer) => {
        if (!live) return;
        if (answer === "taken") {
          setSaid({ kind: "taken" });
          return;
        }
        if (answer !== "free") {
          setSaid(answer === "unknown" ? { kind: "offline" } : { kind: "hint" });
          return;
        }
        free.current.add(wanted);
        setSaid({ kind: "free" });
        setOk(true);
      });
    }, ASK_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted, adding, link, isHandle, check]);

  const next = making?.phase === "done" ? making.next : undefined;
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => {
      if (enterNext && next === "/new/key") enterNext("/new/key?join=1");
      else if (enterNext) enterNext(next);
      else go(next);
    }, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [next, enterNext, go]);

  const typed = (value: string): void => {
    const clean = value.toLowerCase();
    setName(clean);
    const next = clean.trim();
    if (next !== "" && free.current.has(next)) {
      setOk(true);
      setSaid({ kind: "free" });
      return;
    }
    setOk(false);
    setSaid(next === "" ? { kind: "hint" } : !isHandle(next) ? { kind: "form" } : down ? { kind: "offline" } : { kind: "checking" });
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!adding && unregistered) return need();
    if (!free.current.has(wanted)) return;
    setOk(false);
    const keys = !made;
    const cleanNick = nickname.trim();
    setMaking({ phase: keys ? "keys" : "name", keys });
    try {
      const to = await make(wanted, (phase) => setMaking({ phase, keys }), adding, cleanNick !== "" ? cleanNick : undefined);
      setMaking({ phase: "done", keys, next: to });
    } catch (err) {
      const failure = err as MakeFailure;
      setMaking(undefined);
      setSaid({ kind: "failed", failure });
      setMade(failure.made);
      free.current.delete(wanted);
      field.current?.focus();
    }
  };

  const names = stageNames(t);
  const cleanNick = nickname.trim();
  if (making) return <Making phase={making.phase} keys={making.keys} name={wanted} nickname={cleanNick} names={names} t={t} />;
  const { text, tone } = reserved !== "" && said.kind === "free" ? { text: t("Reserved for you"), tone: "id-ok" } : line(said, t);
  const previewName = cleanNick !== "" ? cleanNick : wanted === "" ? t("Your name") : wanted;
  const previewLine = wanted !== "" ? `@${wanted}` : t("How others see you");
  return (
    <form className="jr" onSubmit={(e) => void submit(e)}>
      {embedded ? <EmbeddedNote t={t} /> : null}
      <Stages at="name" part={0.5} names={names} label={t("Sign-up progress")} />
      <h2 {...enter(0)}>{t("Choose a name")}</h2>
      <p {...enter(1, "muted")}>
        {t("People find you by @handle, which is also your page address here; your nickname is how everyone sees you.")}
      </p>
      <div {...enter(2, "jr-field")}>
        <span>@</span>
        <input
          ref={field}
          id="new-handle"
          type="text"
          name="username"
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={t("For example, lin")}
          aria-label={t("Name")}
          value={reserved !== "" ? reserved : name}
          readOnly={reserved !== ""}
          onChange={(e) => typed(e.target.value)}
        />
      </div>
      <p className={tone === "id-ok" ? "jr-said ok" : tone === "id-warn" ? "jr-said warn" : "jr-said"} aria-live="polite">
        {text}
      </p>
      <div {...enter(3, "jr-field jr-nick")}>
        <label className="jr-field-tag" htmlFor="new-nickname">
          {t("Display Name")}
        </label>
        <input
          id="new-nickname"
          type="text"
          name="nickname"
          autoComplete="nickname"
          maxLength={40}
          placeholder={wanted !== "" ? t("Optional, defaults to {name}", { name: wanted }) : t("e.g. Alex Chen (optional)")}
          aria-label={t("Display Name")}
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
        />
      </div>
      <WhoCard mark={mark} name={previewName} line={previewLine} i={4} />
      <div className="jr-acts">
        <button className="btn primary" type="submit" disabled={!ok || down}>
          {needsCity(t("Continue"), down, words)}
        </button>
      </div>
    </form>
  );
}

const ORDER: readonly MakePhase[] = ["keys", "directory", "name"];

function Making({
  phase,
  keys,
  name,
  nickname,
  names,
  t,
}: {
  readonly phase: MakePhase | "done";
  readonly keys: boolean;
  readonly name: string;
  readonly nickname: string;
  readonly names: ReturnType<typeof stageNames>;
  readonly t: T;
}): ReactNode {
  const at = phase === "done" ? ORDER.length : ORDER.indexOf(phase);
  const state = (p: MakePhase): Row["state"] => {
    const i = ORDER.indexOf(p);
    return i < at ? "done" : i === at ? "doing" : "wait";
  };
  const namedText = nickname !== "" ? `${nickname} · @${name}` : `@${name}`;
  const rows: Row[] = [
    ...(keys
      ? [
          {
            id: "keys",
            label: t("Keys"),
            note: t("Created on this device. They never leave it."),
            state: state("keys"),
            text: state("keys") === "done" ? t("Created") : state("keys") === "doing" ? t("Generating…") : t("Waiting"),
          } satisfies Row,
          {
            id: "directory",
            label: t("Identity ID"),
            note: t("Register in the identity directory"),
            state: state("directory"),
            text: state("directory") === "done" ? t("Registered") : state("directory") === "doing" ? t("Registering…") : t("Waiting"),
          } satisfies Row,
        ]
      : []),
    {
      id: "name",
      label: t("Name"),
      state: state("name"),
      text: state("name") === "done" ? namedText : state("name") === "doing" ? t("Registering…") : t("Waiting"),
    },
  ];
  const done = rows.filter((r) => r.state === "done").length;
  return (
    <div className="jr">
      <Stages at="make" part={(done + 0.5) / rows.length} names={names} label={t("Sign-up progress")} />
      <h2>{t("Creating your account…")}</h2>
      <Rows rows={rows} label={t("Creation progress")} bar={false} calm />
      <p className="muted">{t("This takes a few seconds.")}</p>
    </div>
  );
}
