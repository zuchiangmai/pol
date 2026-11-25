// 新建身份 (/new): the first two of its four parts (journey.tsx Stages:
// 名字, 建立, 恢复密钥, 入城). 取一个名字: a handle, with the card the person
// will be shown as under it, drawn as they type. Whether the handle is free is
// asked of the city a moment after the person stops typing; the button goes on
// only for a handle the city said is free. While the city cannot be asked the
// button stays off and says 要联网 (page.tsx needsCity): nothing is made
// without its name. Then 正在建立你的身份 (create.ts make): the keys made
// here, the identity registered in the directory, the name taken, each a row
// that ticks itself off, as the upgrade's 正在迁移 does. A device that holds an
// identity with no name yet, left here part-way, only takes the name (继续).

import type { MainProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { MakePhase } from "../create.ts";
import type { MakeFailure, NameCheck, Person } from "../model.ts";
import { enter, type Row, Rows, Stages, stageNames, WhoCard } from "./journey.tsx";
import { type Chrome, EmbeddedNote, IdentityPage, type Net, type NetHooks, needsCity } from "./page.tsx";

/** How long after the last key the city is asked whether the handle is free. */
const ASK_MS = 350;

export interface CreateFace extends Chrome, Net {
  readonly hooks: { readonly person: Source<Person | undefined>; readonly ready: Source<boolean> } & NetHooks;
  /** Whether a handle has the form of one (2 to 32: lower-case letters, digits, -). */
  readonly isHandle: (name: string) => boolean;
  readonly check: (name: string, adding?: boolean) => Promise<NameCheck>;
  /** Makes the identity and takes the name; where to go next. Rejects with a MakeFailure. */
  readonly make: (name: string, progress?: (phase: MakePhase) => void, adding?: boolean) => Promise<string>;
  /** Moves into the newly created identity's space (reloading on a browser when switching accounts). */
  readonly enter?: (address: string) => void;
}

export type CreateProps = MainProps<CreateFace, "pol-identity">;
type T = CreateProps["t"];

/** What the line under the field says. */
type Said =
  | { readonly kind: "hint" }
  | { readonly kind: "checking" }
  | { readonly kind: "form" }
  | { readonly kind: "taken" }
  | { readonly kind: "free" }
  | { readonly kind: "making" }
  | { readonly kind: "failed"; readonly failure: MakeFailure };

/** What the host said of a name the person asked for, in words that say what to do. */
function refused({ word, why }: MakeFailure, t: T): string {
  if (word === "deny") return t("这个名字已被使用，请换一个。");
  if (word === "bad") return t("这个名字不能使用，请换一个。");
  return t("没有取到名字：{why}", { why });
}

function line(said: Said, t: T): { readonly text: string; readonly tone: string } {
  switch (said.kind) {
    // What a handle may be, said before anything is typed (the line above says what it is for); in red once it is not.
    case "hint":
      return { text: t("2 到 32 位：小写字母、数字、-"), tone: "muted" };
    case "checking":
      return { text: t("正在检查…"), tone: "muted" };
    case "form":
      return { text: t("2 到 32 位：小写字母、数字、-"), tone: "id-warn" };
    case "taken":
      return { text: t("这个名字已被使用，请换一个。"), tone: "muted" };
    case "free":
      return { text: t("可以使用"), tone: "id-ok" };
    case "making":
      return { text: t("正在创建…"), tone: "muted" };
    case "failed":
      return {
        text: said.failure.made ? refused(said.failure, t) : t("没有建成：{why}", { why: said.failure.why }),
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
    <IdentityPage title={t("注册")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Form key={move} {...props} held={held} heldDid={heldDid} adding={adding} t={t} /> : null}
    </IdentityPage>
  );
}

/** How long the rows stay ticked before the next part: long enough to see that everything went. */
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
  need,
  words,
  t,
}: CreateProps & { readonly held: boolean; readonly heldDid: string | undefined; readonly adding: boolean }): ReactNode {
  // The button needs the city's answer: off while the city cannot be reached, and it says so.
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const [name, setName] = useState("");
  const [said, setSaid] = useState<Said>({ kind: "hint" });
  const [ok, setOk] = useState(false);
  const [made, setMade] = useState(held);
  const [mark] = useState(heldDid ?? "");
  /** While the identity is being made: the part it is in, and where to go once it is done. */
  const [making, setMaking] = useState<{ readonly phase: MakePhase | "done"; readonly keys: boolean; readonly next?: string }>();
  /** The handles the city said are free, as they were typed. */
  const free = useRef(new Set<string>());
  const field = useRef<HTMLInputElement>(null);
  const wanted = name.trim().toLowerCase();

  // Whether the handle is free is the city's to say, a moment after the last key; while it cannot be asked, the host
  // decides when the name is written.
  useEffect(() => {
    if (wanted === "" || !isHandle(wanted) || free.current.has(wanted)) return;
    let live = true;
    const timer = setTimeout(() => {
      void check(wanted, adding).then((answer) => {
        if (!live) return;
        if (answer === "taken") {
          setSaid({ kind: "taken" });
          return;
        }
        if (answer !== "free") {
          setSaid({ kind: "hint" });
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
  }, [wanted, adding, isHandle, check]);

  // Everything ticked: a moment to see it, then the next part.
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
    setSaid(next === "" ? { kind: "hint" } : !isHandle(next) ? { kind: "form" } : { kind: "checking" });
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!adding && unregistered) return need();
    if (!free.current.has(wanted)) return;
    setOk(false);
    const keys = !made;
    setMaking({ phase: keys ? "keys" : "name", keys });
    try {
      const to = await make(wanted, (phase) => setMaking({ phase, keys }), adding);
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
  if (making) return <Making phase={making.phase} keys={making.keys} name={wanted} names={names} t={t} />;
  const { text, tone } = line(said, t);
  return (
    <form className="jr" onSubmit={(e) => void submit(e)}>
      {embedded ? <EmbeddedNote t={t} /> : null}
      <Stages at="name" part={0.5} names={names} label={t("注册进度")} />
      <h2 {...enter(0)}>{t("取一个名字")}</h2>
      <p {...enter(1, "muted")}>{t("别人用 @名字 找到你，也是你在本城的网址（入城后还可在花园填写昵称）。")}</p>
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
          placeholder={t("例如 lin")}
          aria-label={t("名字")}
          value={name}
          onChange={(e) => typed(e.target.value)}
        />
      </div>
      <p className={tone === "id-ok" ? "jr-said ok" : tone === "id-warn" ? "jr-said warn" : "jr-said"} aria-live="polite">
        {text}
      </p>
      <WhoCard mark={mark} name={wanted === "" ? t("你的名字") : wanted} line={t("别人看到的你")} i={3} />
      <div className="jr-acts">
        <button className="btn primary" type="submit" disabled={!ok || down}>
          {needsCity(t("继续"), down, words)}
        </button>
      </div>
    </form>
  );
}

const ORDER: readonly MakePhase[] = ["keys", "directory", "name"];

/** 正在建立你的身份: one row a part of `make`, each ticked off as the next begins. */
function Making({
  phase,
  keys,
  name,
  names,
  t,
}: {
  readonly phase: MakePhase | "done";
  /** Whether keys are made here (no identity on this device yet); else only the name is taken. */
  readonly keys: boolean;
  readonly name: string;
  readonly names: ReturnType<typeof stageNames>;
  readonly t: T;
}): ReactNode {
  const at = phase === "done" ? ORDER.length : ORDER.indexOf(phase);
  const state = (p: MakePhase): Row["state"] => {
    const i = ORDER.indexOf(p);
    return i < at ? "done" : i === at ? "doing" : "wait";
  };
  const rows: Row[] = [
    ...(keys
      ? [
          {
            id: "keys",
            label: t("钥匙"),
            note: t("在这台设备上生成，不离开它"),
            state: state("keys"),
            text: state("keys") === "done" ? t("已生成") : state("keys") === "doing" ? t("正在生成") : t("等待中"),
          } satisfies Row,
          {
            id: "directory",
            label: t("身份号"),
            note: t("登记到身份目录"),
            state: state("directory"),
            text: state("directory") === "done" ? t("已登记") : state("directory") === "doing" ? t("正在登记") : t("等待中"),
          } satisfies Row,
        ]
      : []),
    {
      id: "name",
      label: t("名字"),
      state: state("name"),
      text: state("name") === "done" ? `@${name}` : state("name") === "doing" ? t("正在登记") : t("等待中"),
    },
  ];
  const done = rows.filter((r) => r.state === "done").length;
  return (
    <div className="jr">
      <Stages at="make" part={(done + 0.5) / rows.length} names={names} label={t("注册进度")} />
      <h2>{t("正在创建你的账号")}</h2>
      <Rows rows={rows} label={t("创建进度")} bar={false} calm />
      <p className="muted">{t("大约几秒钟。")}</p>
    </div>
  );
}
