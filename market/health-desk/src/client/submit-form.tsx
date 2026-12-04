import { Button } from "@pol/ui-kit/button";
import { Combobox } from "@pol/ui-kit/combobox";
import { Input } from "@pol/ui-kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { type ReactNode, useRef, useState } from "react";
import type { Kit, T } from "./face.ts";
import { CATALOG } from "./lib/metrics/catalog.data.ts";
import { type Entry, entriesToObs, findMetrics, unitsOf } from "./lib/submit.ts";
import { Header, Note } from "./parts.tsx";
import { labelOf } from "./text.ts";

const blank = (): Entry => ({ metric: null, value: "", unit: "" });

function formText(t: T, code: string): string {
  switch (code) {
    case "metric":
      return t("Choose a metric first.");
    case "value":
      return t("Enter a valid number.");
    case "unit":
      return t("Choose a unit first.");
    case "device":
      return t("Choose a device first.");
    case "dup":
      return t("Each metric can be used only once.");
    case "many":
      return t("Too many metrics.");
    default:
      return t("Add a metric first.");
  }
}

export function SubmitScreen({ k, qr, uid }: { readonly k: Kit; readonly qr: string; readonly uid: string }): ReactNode {
  const { t, p } = k;
  const [device, setDevice] = useState("");
  const nextKey = useRef(1);
  const [rows, setRows] = useState<readonly (Entry & { readonly key: number })[]>(() => [{ ...blank(), key: 0 }]);
  const [open, setOpen] = useState(-1);
  const [text, setText] = useState("");
  const [err, setErr] = useState<{ readonly code: string; readonly row?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const prepared = useRef<{ readonly key: string; readonly built: { readonly id: string; readonly ct: string } } | null>(null);
  const set = (i: number, patch: Partial<Entry>): void => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const devices = p.useBoard((x) => x.board?.devices) ?? [];
  const name = p.useNotes((n) => labelOf(t, n, uid));
  const chosen = device || (devices.length === 1 ? (devices[0]?.id ?? "") : "");

  const submit = async (): Promise<void> => {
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
        const b = await p.seal({ qr, device: chosen, obs: parsed.obs });
        if (!b.ok) return k.fail(b.code);
        built = b;
        prepared.current = { key, built: b };
      }
      const sent = built;
      const r = await p.submit({ qr, device: chosen, id: sent.id, ct: sent.ct });
      if (!r.ok) return k.fail(r.code);
      prepared.current = null;
      p.toast(t("Submitted"));
      void k.customer(qr);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header title={t("Manual Submission")} p={p} back={() => void k.customer(qr)} t={t} />
      <div className="dk-pad">
        <p className="dk-who">{name}</p>
        <div className="dk-field">
          <span className="dk-label">{t("Device")}</span>
          <div className="dk-seg">
            {devices.map((d) => (
              <Button key={d.id} variant="ghost" className="dk-seg-b" aria-pressed={chosen === d.id} onClick={() => setDevice(d.id)}>
                {d.name}
              </Button>
            ))}
          </div>
          {!devices.length ? <Note>{t("No devices yet")}</Note> : null}
        </div>
        {rows.map((r, i) => {
          const units = r.metric ? unitsOf(r.metric) : [];
          const bad = err?.row === i;
          return (
            <div key={r.key} className={bad ? "dk-entry dk-bad" : "dk-entry"}>
              <Combobox
                open={open === i}
                onOpenChange={(on) => {
                  setOpen(on ? i : -1);
                  if (on) setText("");
                }}
                trigger={
                  <Button variant="ghost" className="dk-wrap">
                    {r.metric ? r.metric[1] : t("Choose Metric")}
                  </Button>
                }
                label={t("Metric")}
                placeholder={t("Search by metric name or code")}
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
                <Input
                  label={t("Value")}
                  inputMode="decimal"
                  maxLength={40}
                  value={r.value}
                  onChange={(e) => set(i, { value: e.target.value })}
                />
                {r.metric && units.length > 1 ? (
                  <Select value={r.unit} onValueChange={(u) => set(i, { unit: u })}>
                    <SelectTrigger aria-label={t("Unit")}>
                      <SelectValue placeholder={t("Choose Unit")} />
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
                  <span className="dk-unit">{units[0] || t("No unit")}</span>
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
                  {t("Remove")}
                </Button>
              ) : null}
            </div>
          );
        })}
        <Button variant="ghost" onClick={() => setRows((all) => [...all, { ...blank(), key: nextKey.current++ }])}>
          {t("Add Metric")}
        </Button>
        {err ? <p className="dk-err">{formText(t, err.code)}</p> : null}
        <p className="dk-banner dk-static">
          {t("Results will be encrypted and sent to this user. The server can’t read them.", { $key: true })}
        </p>
        <Note>{t("This is signed in your name. The customer’s app marks it as a manual entry and shows who entered it.")}</Note>
        <Button variant="primary" className="dk-block" disabled={busy} onClick={() => void submit()}>
          {t("Encrypt and Submit")}
        </Button>
      </div>
    </>
  );
}
