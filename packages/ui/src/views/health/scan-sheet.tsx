/* 扫码纸：有相机就用相机（@pol/ui/qr 的 lens，人点了才开），也能把码粘进来。onCode 返回 true 表示收下了，纸收起；
   返回字符串就写在纸上。V0.2 的 scan 靠外壳的 os.sheet 画 HTML，pol 的外壳已经没有它，这里改用健康自己的 Sheet。 */
import { useEffect, useRef, useState } from "react";
import { lens } from "../../qr/index.js";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { Sheet } from "../../v02/ui/sheet";
import { useSheetHost } from "./parts.tsx";

const t = domain("health");

export interface ScanAsk {
  title: string;
  hint: string;
  onCode(code: string): true | string | Promise<true | string>;
}

/** 一次只有一张扫码纸：deps.scan 放进来，app.tsx 画出来 */
export function scanAsks() {
  let now: ScanAsk | null = null;
  const subs = new Set<() => void>();
  const set = (a: ScanAsk | null) => {
    now = a;
    for (const fn of [...subs]) fn();
  };
  return {
    get: () => now,
    set,
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}
export type ScanAsks = ReturnType<typeof scanAsks>;

export function ScanSheet({ ask, close }: { ask: ScanAsk; close: () => void }) {
  const host = useSheetHost();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const done = useRef(false);
  const take = async (c: string): Promise<void> => {
    if (done.current || !c.trim()) return;
    const r = await ask.onCode(c.trim());
    if (r === true) {
      done.current = true;
      close();
    } else setErr(r || t("此码无效"));
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => (box ? (lens(box, (c: string) => void takeRef.current(c)) as () => void) : undefined), [box]);
  const ok = () => (code.trim() ? void take(code) : setErr(t("请先粘贴")));
  return (
    <Sheet open onOpenChange={(o) => !o && close()} title={ask.title} closeLabel={t("关闭")} container={host} error={err}>
      {ask.hint ? <p className="h-m">{ask.hint}</p> : null}
      <div className="cam" ref={setBox} />
      <div className="h-scan-row">
        <input
          className="field grow"
          id="scanCode"
          placeholder={t("粘贴码")}
          aria-label={t("粘贴码")}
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
        <Button variant="primary" data-ok="" onClick={ok}>
          {t("确定")}
        </Button>
      </div>
    </Sheet>
  );
}
