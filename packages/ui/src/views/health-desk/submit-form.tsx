/* 手动提交结果：指标与单位选择与用户版共用目录（lib/health/metrics）。在这个浏览器里签名并加密，服务器只看到密文。 */
import { useRef, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button.tsx";
import { Combobox } from "../../v02/ui/combobox.tsx";
import { Input } from "../../v02/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../v02/ui/select.tsx";
import type { Ctx } from "./ctx.ts";
import { buildSubmission, type Entry, entriesToObs, findMetrics, unitsOf } from "./lib/health/desk/submit.ts";
import { CATALOG } from "./lib/health/metrics/catalog.data.ts";
import { Header, Note } from "./parts.tsx";

const t = domain("health-desk");

const blank = (): Entry => ({ metric: null, value: "", unit: "" });

function formText(code: string): string {
  switch (code) {
    case "metric":
      return t("请先选择指标");
    case "value":
      return t("请填写正确的数值");
    case "unit":
      return t("请先选择单位");
    case "device":
      return t("请先选择设备");
    case "dup":
      return t("指标不可重复");
    case "many":
      return t("指标过多");
    default:
      return t("请先添加指标");
  }
}

export function SubmitScreen({ c, qr, uid }: { c: Ctx; qr: string; uid: string }) {
  const [device, setDevice] = useState("");
  const [rows, setRows] = useState<Entry[]>([blank()]);
  const [open, setOpen] = useState(-1);
  const [text, setText] = useState("");
  const [err, setErr] = useState<{ code: string; row?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  /* 网络错误后重试：同一份内容沿用已签好、封好的那一份，不另生成 id */
  const prepared = useRef<{ key: string; built: { id: string; ct: Uint8Array } } | null>(null);
  const set = (i: number, patch: Partial<Entry>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const devices = c.board?.devices ?? [];
  /* 只有一台设备时不用再点一次 */
  const chosen = device || (devices.length === 1 ? (devices[0]?.id ?? "") : "");

  const submit = async () => {
    if (busy) return;
    if (!chosen) return setErr({ code: "device" });
    const parsed = entriesToObs(rows);
    if (!parsed.ok) return setErr({ code: parsed.code, ...(parsed.row === undefined ? {} : { row: parsed.row }) });
    setErr(null);
    setBusy(true);
    try {
      const key = JSON.stringify([chosen, parsed.obs, qr]);
      let built = prepared.current?.key === key ? prepared.current.built : null;
      if (!built) {
        const b = await buildSubmission(c.os, { qr, device: chosen, obs: parsed.obs, ...(c.maxCt ? { max: c.maxCt } : {}) });
        if (!b.ok) return c.fail(b.code);
        built = b;
        prepared.current = { key, built: b };
      }
      const sent = built;
      const r = await c.act(`submit:${sent.id}`, (o) => c.desk.submit({ qr, device: chosen, id: sent.id, ct: sent.ct }, o));
      if (!r.ok) return c.fail(r.code);
      prepared.current = null;
      c.os.toast(t("已提交"));
      void c.customer(qr);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header title={t("手动提交")} back={() => void c.customer(qr)} />
      <div className="dk-pad">
        <p className="dk-who">{c.label(uid)}</p>
        <div className="dk-field">
          <span className="dk-label">{t("设备")}</span>
          <div className="dk-seg">
            {devices.map((d) => (
              <Button key={d.id} variant="ghost" className="dk-seg-b" aria-pressed={chosen === d.id} onClick={() => setDevice(d.id)}>
                {d.name}
              </Button>
            ))}
          </div>
          {!devices.length ? <Note>{t("暂无设备")}</Note> : null}
        </div>
        {rows.map((r, i) => {
          const units = r.metric ? unitsOf(r.metric) : [];
          const bad = err?.row === i;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: as in V0.2, a row is its place in the form
            <div key={i} className={bad ? "dk-entry dk-bad" : "dk-entry"}>
              <Combobox
                open={open === i}
                onOpenChange={(on) => {
                  setOpen(on ? i : -1);
                  if (on) setText("");
                }}
                trigger={
                  <Button variant="ghost" className="dk-wrap">
                    {r.metric ? r.metric[1] : t("选择指标")}
                  </Button>
                }
                label={t("指标")}
                placeholder={t("搜索指标名称或代码")}
                maxLength={40}
                text={text}
                onTextChange={setText}
                groups={[{ items: findMetrics(text, 40).map((m) => ({ value: m[0], label: m[1], hint: m[0] })) }]}
                onPick={(code) => {
                  const m = CATALOG.find((x) => x[0] === code) ?? null;
                  set(i, { metric: m, unit: "" });
                  setOpen(-1);
                }}
              />
              {r.metric ? <span className="dk-code-hint">{r.metric[0]}</span> : null}
              <div className="dk-entry-in">
                <Input label={t("数值")} inputMode="decimal" maxLength={40} value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
                {r.metric && units.length > 1 ? (
                  <Select value={r.unit} onValueChange={(u) => set(i, { unit: u })}>
                    <SelectTrigger aria-label={t("单位")}>
                      <SelectValue placeholder={t("选择单位")} />
                    </SelectTrigger>
                    <SelectContent>
                      {units.map((u) => (
                        <SelectItem key={u} value={u}>
                          {u}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : r.metric ? (
                  <span className="dk-unit">{units[0] || t("无单位")}</span>
                ) : null}
              </div>
              {rows.length > 1 ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setRows((all) => all.filter((_, j) => j !== i));
                    setErr(null);
                  }}
                >
                  {t("移除")}
                </Button>
              ) : null}
            </div>
          );
        })}
        <Button variant="ghost" onClick={() => setRows((all) => [...all, blank()])}>
          {t("添加指标")}
        </Button>
        {err ? <p className="dk-err">{formText(err.code)}</p> : null}
        <p className="dk-banner dk-static">{t("结果将加密发送至此用户，服务器无法读取", { $key: true })}</p>
        <Note>{t("将以你的名义签名，顾客的应用会标为人工录入并显示录入人")}</Note>
        <Button variant="primary" className="dk-block" disabled={busy} onClick={() => void submit()}>
          {t("加密并提交")}
        </Button>
      </div>
    </>
  );
}
