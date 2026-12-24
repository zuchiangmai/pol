import { domain } from "@pol/locale/words";
import { lens } from "@pol/qr";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useEffect, useRef, useState } from "react";
import { useSheetHost } from "./parts.tsx";

const t = domain("health");
const tOs = domain("os");

export interface ScanAsk {
  title: string;
  hint: string;
  onCode(code: string): true | string | Promise<true | string>;
}

export function ScanSheet({ ask, close }: { ask: ScanAsk; close: () => void }) {
  const host = useSheetHost();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const busy = useRef(false);
  const take = async (c: string): Promise<void> => {
    if (busy.current || !c.trim()) return;
    busy.current = true;
    const r = await Promise.resolve()
      .then(() => ask.onCode(c.trim()))
      .catch(() => t("Couldn’t finish. Try again."));
    if (r === true) return close();
    busy.current = false;
    setErr(r || t("This code isn’t valid. Scan it again or try another code."));
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => (box ? (lens(box, (c: string) => void takeRef.current(c)) as () => void) : undefined), [box]);
  const ok = () => (code.trim() ? void take(code) : setErr(tOs("Paste it first.")));
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && close()}
      title={ask.title}
      closeLabel={t("Close")}
      container={host}
      error={err}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus();
      }}
    >
      {ask.hint ? <p className="h-m">{ask.hint}</p> : null}
      <div className="cam" ref={setBox} />
      <div className="h-scan-row">
        <input
          className="h-scan-in"
          id="scanCode"
          placeholder={tOs("Paste a code")}
          aria-label={tOs("Paste a code")}
          autoComplete="off"
          aria-invalid={err ? true : undefined}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setErr("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") ok();
          }}
        />
        <Button variant="primary" data-ok="" onClick={ok}>
          {t("Use this code")}
        </Button>
      </div>
    </Sheet>
  );
}
