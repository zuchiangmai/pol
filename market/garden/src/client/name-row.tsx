/* 发布花园的纸上的「地址」（V0.2 由身份往 garden.handle 那一格画短名那一行，画法和样子照搬）。
   pol 的名字归花园（garden/name，先到先得，一人一个），网站就在 /@名字：有名字的人这一行只写地址；没有名字的人在这里取一个，
   边打边查，能用的框里右边一个勾，不能用的一个叉、下面一句为什么。纸给两个钩子：valid(能不能发) 让它把「发布」按住，
   ready(取名的那一步) 让它点「发布」时先把名字取下来，取不下来就不发。 */
import { SITE_NAME } from "@pol/app-kit";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { GardenModel } from "../model.ts";
import type { T } from "./face.ts";

type State = "" | "ok" | "bad" | "busy";

export interface NameRowProps {
  /** The person's name in the city now ("" with none), and who they are. */
  readonly name: string;
  readonly me: string;
  /** The city's host as the page shows it. */
  readonly host: string;
  readonly resolve: GardenModel["resolve"];
  readonly takeName: GardenModel["takeName"];
  readonly t: T;
  /** The sheet's hook: whether 发布 may be pressed. */
  readonly valid?: (ok: boolean) => void;
  /** The sheet's hook: the step 发布 waits for before it publishes. */
  readonly ready?: (step: () => Promise<void>) => void;
  /** Told the name once it is taken. */
  readonly changed?: (name: string) => void;
}

const MARK: Readonly<Record<State, string>> = { "": "", ok: "✓", bad: "✕", busy: "…" };

/** Why taking a name failed, in the person's words: the city's host said no, or could not be asked. */
function whyNot(err: unknown, t: T): string {
  const word = err !== null && typeof err === "object" && "word" in err ? String((err as { word: unknown }).word) : "";
  if (word === "deny") return t("这个名字已有人用", { $ctx: "花园的名字（网址 /@名字）已被别人取走" });
  if (word === "offline" || word === "timeout") return t("无法连接");
  return err instanceof Error ? err.message : String(err);
}

export function NameRow({ name, me, host, resolve, takeName, t, valid, ready, changed }: NameRowProps): ReactNode {
  const format = useCallback((): string => t("2 到 32 位：小写字母、数字和 -", { $ctx: "花园的名字（网址 /@名字）的写法" }), [t]);
  const taken = useCallback((): string => t("这个名字已有人用", { $ctx: "花园的名字（网址 /@名字）已被别人取走" }), [t]);
  const [want, setWant] = useState("");
  const [state, setState] = useState<State>("");
  const [why, setWhy] = useState("");
  const [taking, setTaking] = useState(false);
  const asking = useRef(0);
  const wanted = useRef("");
  const ok = useRef(false);
  const named = useRef(name);
  named.current = name;

  const show = useCallback(
    (next: State, text = ""): void => {
      setState(next);
      setWhy(text);
      ok.current = next === "ok";
      valid?.(next === "ok");
    },
    [valid],
  );

  // With a name, the address is it: nothing to take, 发布 goes on.
  useEffect(() => {
    if (name !== "") valid?.(true);
    else valid?.(ok.current);
  }, [name, valid]);

  // 发布 first takes the name typed, and publishes only once the city's host has given it.
  useEffect(() => {
    ready?.(async () => {
      if (named.current !== "") return;
      const n = wanted.current;
      if (!ok.current) {
        const text = n === "" ? format() : SITE_NAME.test(n) ? why : format();
        show("bad", text);
        throw new Error(text);
      }
      asking.current += 1;
      show("busy");
      setTaking(true);
      try {
        await takeName(n);
        show("ok");
        changed?.(n);
      } catch (err) {
        show("bad", whyNot(err, t));
        throw err;
      } finally {
        setTaking(false);
      }
    });
  });

  // Asked a moment after the last key: free, taken, or not a name.
  useEffect(() => {
    if (name !== "" || want === "") return undefined;
    const mine = ++asking.current;
    if (!SITE_NAME.test(want)) {
      show("bad", format());
      return undefined;
    }
    show("busy");
    const timer = setTimeout(() => {
      void resolve(want).then((found) => {
        if (mine !== asking.current) return;
        if (found.kind === "offline") show("bad", t("无法连接"));
        else if (found.kind === "person" && found.id !== me) show("bad", taken());
        else show("ok");
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [resolve, name, want, show, me, t, format, taken]);

  if (name !== "")
    return (
      <div className="id-addr">
        <span className="id-addr-host">{host}/@</span>
        <b className="id-addr-name">{name}</b>
      </div>
    );
  return (
    <>
      <div className="id-addr">
        <span className="id-addr-host">{host}/@</span>
        <span className="id-addr-box">
          <input
            className="id-addr-in"
            value={want}
            maxLength={32}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={t("取一个名字", { $ctx: "花园的名字（网址 /@名字）：还没有名字时，输入框里的提示" })}
            aria-label={t("名字", { $ctx: "花园的名字（网址 /@名字）" })}
            aria-invalid={state === "bad"}
            aria-describedby="gardenNameWhy"
            readOnly={taking}
            onChange={(event) => {
              // A name has only small letters: what is typed is turned into the name it will be.
              const next = event.target.value.toLowerCase();
              wanted.current = next;
              setWant(next);
              if (next === "") show("");
            }}
          />
          <span className="id-addr-mark" data-state={state} aria-hidden="true">
            {MARK[state]}
          </span>
        </span>
      </div>
      <p className="id-addr-why" id="gardenNameWhy" hidden={why === ""}>
        {why}
      </p>
    </>
  );
}
