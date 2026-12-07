import { SITE_NAME } from "@pol/app-kit";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { GardenModel } from "../model.ts";
import type { T } from "./store.ts";

type State = "" | "ok" | "bad" | "busy";

interface NameRowProps {
  readonly name: string;
  readonly me: string;
  readonly host: string;
  readonly resolve: GardenModel["resolve"];
  readonly takeName: GardenModel["takeName"];
  readonly t: T;
  readonly valid?: (ok: boolean) => void;
  readonly ready?: (step: () => Promise<void>) => void;
  readonly changed?: (name: string) => void;
}

const MARK: Readonly<Record<State, string>> = { "": "", ok: "✓", bad: "✕", busy: "…" };

function whyNot(err: unknown, t: T): string {
  const word = err !== null && typeof err === "object" && "word" in err ? String((err as { word: unknown }).word) : "";
  if (word === "deny") return t("This name is taken.", { $ctx: "Garden name (URL /@name): already taken by someone else" });
  if (word === "offline" || word === "timeout") return t("Couldn’t connect.");
  return err instanceof Error ? err.message : String(err);
}

export function NameRow({ name, me, host, resolve, takeName, t, valid, ready, changed }: NameRowProps): ReactNode {
  const format = useCallback((): string => t("2–32 characters: a–z, 0–9 and -", { $ctx: "Garden name (URL /@name): format rules" }), [t]);
  const taken = useCallback(
    (): string => t("This name is taken.", { $ctx: "Garden name (URL /@name): already taken by someone else" }),
    [t],
  );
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

  useEffect(() => {
    if (name !== "") valid?.(true);
    else valid?.(ok.current);
  }, [name, valid]);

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
        if (found.kind === "offline") show("bad", t("Couldn’t connect."));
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
            placeholder={t("Choose a name", { $ctx: "Garden name (URL /@name): placeholder while no name is set" })}
            aria-label={t("Name", { $ctx: "Garden name (URL /@name)" })}
            aria-invalid={state === "bad"}
            aria-describedby="gardenNameWhy"
            readOnly={taking}
            onChange={(event) => {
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
