// What lies over the booklet, each the parts library's Sheet: the code 出示
// shows, the person met, and the 扫码 sheet. The first two are put in the
// booklet's own box (`frame`), so they take its colours, and keep the
// booklet's look (passport.css): their title is for screen readers, as their
// dialog's name was. The 扫码 sheet is the parts library's as it is, as V0.2's
// sheet was: the camera's viewfinder (the plugin's lens) and a field to paste
// a code into. Each is given props and nothing else.

import type { domain } from "@pol/locale/words";
import type { MainProps } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Qr, Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type Met, type PassportModel, REDO_MS } from "../model.ts";

export interface PassportWords {
  readonly passport: ReturnType<typeof domain>;
  readonly os: ReturnType<typeof domain>;
  readonly kernel: ReturnType<typeof domain>;
}

/** A code older than this was not signed just now (V0.2's 本人). */
const FRESH_MS = 30_000;

type T = MainProps<object, "pol-passport">["t"];

/** What wraps an SVG so that it takes no room of its own (as V0.2's Raw did): the SVG still gets .sigil and the like. */
export function Contents({ children }: { readonly children: ReactNode }): ReactNode {
  return <span style={{ display: "contents" }}>{children}</span>;
}

/** 出示: the code for the page it was pressed on, signed again every REDO_MS; the line under it runs out as it ages. */
export function CodeSheet({
  code,
  did,
  name,
  city,
  label,
  frame,
  onClose,
  t,
  words,
}: {
  readonly code: PassportModel["code"];
  readonly did: string;
  readonly name: string;
  readonly city: string | undefined;
  readonly label: string;
  readonly frame: HTMLElement | null;
  readonly onClose: () => void;
  readonly t: T;
  readonly words: PassportWords;
}): ReactNode {
  const [drawn, setDrawn] = useState<{ readonly text: string; readonly n: number }>({ text: "", n: 0 });
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let on = true;
    const sign = async (): Promise<void> => {
      try {
        const text = await code(city);
        if (on) setDrawn((was) => ({ text, n: was.n + 1 }));
      } catch (err) {
        if (on) setFailed(err instanceof Error ? err.message : String(err));
      }
    };
    void sign();
    const timer = setInterval(() => void sign(), REDO_MS);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [code, city]);
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={words.passport("身份码")}
      closeLabel={words.kernel("关闭")}
      closable={false}
      container={frame}
      className="pf-sheet pf-code"
    >
      <div className="pf-card">
        <div className="pf-who">
          <span className="pf-av">
            <Contents>
              <Sigil value={did} size={46} />
            </Contents>
          </span>
          <div>
            <b>{name === "" ? t("持照人") : name}</b>
            {label !== "" ? <small>{label}</small> : null}
          </div>
        </div>
        <span className="pf-qr">{drawn.text === "" ? null : <Qr value={drawn.text} />}</span>
        {failed !== "" ? <small>{failed}</small> : null}
        <div className="pf-tick">
          <i key={drawn.n} style={{ animationDuration: `${REDO_MS}ms` }} />
        </div>
      </div>
    </Sheet>
  );
}

/** 相遇: the person whose code was just checked, as their own page; 本人 while the code is fresh. */
export function MetSheet({
  met,
  frame,
  onClose,
  t,
  words,
}: {
  readonly met: Met;
  readonly frame: HTMLElement | null;
  readonly onClose: () => void;
  readonly t: T;
  readonly words: PassportWords;
}): ReactNode {
  const age = Math.max(0, Date.now() - met.at);
  const where =
    met.city === ""
      ? ""
      : met.standing === "coordinator"
        ? words.passport("{city} · 协调者", { city: met.cityName })
        : met.standing === "resident"
          ? words.passport("{city} · 居民", { city: met.cityName })
          : met.standing === "not"
            ? t("不是{city}居民", { city: met.cityName })
            : t("{city} · 未能核实", { city: met.cityName });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={words.passport("相遇")}
      closeLabel={words.kernel("关闭")}
      closable={false}
      container={frame}
      className="pf-sheet pf-met"
    >
      <div className="pf-metpage">
        <div className="pf-face pf-pg pf-me">
          <p className="pf-k">{t("持有人")}</p>
          <span className="pf-photo">
            <Contents>
              <Sigil value={met.who} size={84} />
            </Contents>
          </span>
          <h3 className={met.name === "" ? "pf-none" : undefined}>{met.name === "" ? `${met.who.slice(0, 16)}…` : met.name}</h3>
          {where !== "" ? <p className="pf-ln">{where}</p> : null}
          <p className="pf-ln">{t("签名已按 TA 的身份文档核验")}</p>
          {age <= FRESH_MS ? (
            <span className="pf-seal pf-okay">{words.passport("本人")}</span>
          ) : (
            <span className="pf-seal pf-ghost">{t("{n} 秒前生成", { n: Math.round(age / 1000) })}</span>
          )}
        </div>
      </div>
      <button type="button" className="pf-big" onClick={onClose}>
        {words.kernel("关闭")}
      </button>
    </Sheet>
  );
}

/**
 * 扫码: the camera when there is one (the plugin's lens, opened as V0.2's opens it), and a field to paste a code
 * into. `onCode` answers true when the code was taken (the sheet closes), or what to say under the field.
 */
export function ScanSheet({
  lens,
  onCode,
  onClose,
  words,
}: {
  readonly lens: (box: HTMLElement, onCode: (code: string) => void) => () => void;
  readonly onCode: (code: string) => Promise<true | string>;
  readonly onClose: () => void;
  readonly words: PassportWords;
}): ReactNode {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const done = useRef(false);
  const take = async (text: string): Promise<void> => {
    if (done.current) return;
    let said: true | string;
    try {
      said = await onCode(text.trim());
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    }
    if (said === true) {
      done.current = true;
      onClose();
    } else setErr(said || words.os("此码无效"));
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  // The viewfinder opens once the sheet's box is there (the sheet draws its content after it opens), and closes with it.
  const cam = useCallback((node: HTMLDivElement | null) => (node ? lens(node, (s) => void takeRef.current(s)) : undefined), [lens]);
  const ok = (): void => {
    if (code.trim()) void take(code);
    else setErr(words.os("请先粘贴"));
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={words.passport("扫码")}
      closeLabel={words.kernel("关闭")}
      {...(err ? { error: err } : {})}
    >
      <div className="cam" ref={cam} />
      <div className="pf-scan-row">
        <input
          className="pf-scan-in"
          placeholder={words.os("粘贴码")}
          aria-label={words.os("粘贴码")}
          autoComplete="off"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setErr("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") ok();
          }}
        />
        <Button variant="primary" data-ok onClick={ok}>
          {words.os("确定")}
        </Button>
      </div>
    </Sheet>
  );
}
