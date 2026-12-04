import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { T } from "./face.ts";

const RETRY_AFTER_MS = 3000;

/** 要扫什么：纸的标题、一句提示，和收到一张码以后做什么（true 收下并关纸，一句话写在框下面） */
export interface ScanAsk {
  readonly title: string;
  readonly hint: string;
  readonly take: (code: string) => Promise<true | string>;
}

export function Scan({
  ask,
  close,
  lens,
  now,
  t,
}: {
  readonly ask: ScanAsk;
  readonly close: () => void;
  readonly lens: (box: HTMLElement, onCode: (code: string) => void) => () => void;
  readonly now: () => number;
  readonly t: T;
}): ReactNode {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const done = useRef(false);
  const taking = useRef<{ readonly code: string; readonly p: Promise<true | string> } | null>(null);
  const failed = useRef<{ readonly code: string; readonly text: string; readonly at: number } | null>(null);

  const once = (c: string): Promise<true | string> => {
    const f = failed.current;
    if (f && f.code === c && now() - f.at < RETRY_AFTER_MS) return Promise.resolve(f.text);
    const held = taking.current;
    if (held?.code === c) return held.p;
    const p: Promise<true | string> = ask
      .take(c)
      .then((r) => {
        failed.current = r === true ? null : { code: c, text: r, at: now() };
        return r;
      })
      .finally(() => {
        if (taking.current?.p === p) taking.current = null;
      });
    taking.current = { code: c, p };
    return p;
  };
  const take = async (c: string): Promise<void> => {
    if (done.current) return;
    const r = await once(c.trim());
    if (r === true) {
      done.current = true;
      close();
    } else setErr(r || t("This code isn’t valid."));
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => (box ? lens(box, (c) => void takeRef.current(c)) : undefined), [box, lens]);
  const ok = (): void => {
    if (code.trim()) void take(code);
    else setErr(t("Paste it first."));
  };

  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={ask.title}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
    >
      {ask.hint ? <p className="dk-note">{ask.hint}</p> : null}
      <div className="cam" ref={setBox} />
      <div className="dk-scan-row">
        <input
          className="dk-scan-in"
          placeholder={t("Paste a code")}
          aria-label={t("Paste a code")}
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
        <Button variant="primary" onClick={ok}>
          {t("OK")}
        </Button>
      </div>
    </Sheet>
  );
}
