import { domain } from "@pol/locale/words";
import { Switch } from "@pol/ui-kit/switch";
import { ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { Bar, Placeholder } from "./bones.tsx";
import { type CountState, countOn } from "./count.ts";
import type { Deps } from "./deps.ts";
import { privacyControl } from "./env.ts";
import { Failed, RowButton, TopBar } from "./parts.tsx";

const t = domain("health");

export function StatsPage({ deps, back, gpc = privacyControl() }: { deps: Deps; back: () => void; gpc?: boolean }) {
  const id = useId();
  const [st, setSt] = useState<CountState | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const s = await deps.count.state().catch(() => null);
    setFailed(!s);
    if (s) setSt(s);
  }, [deps]);
  useEffect(() => {
    void load();
  }, [load]);
  const on = st ? countOn(st, gpc) : false;
  return (
    <div className="h-page h-stats">
      <TopBar title={t("Privacy and Statistics")} back="page" onBack={back} />
      <div className="h-sync-on">
        <label htmlFor={id}>{t("Anonymous usage count")}</label>
        <Switch
          id={id}
          checked={on}
          disabled={!st}
          onCheckedChange={(v) =>
            void (async () => {
              try {
                await deps.count.setEnabled(v);
              } catch {
                deps.shell.toast(t("Couldn’t save. Try again, and reload the page if it keeps failing."), true);
              }
              await load();
            })()
          }
        />
      </div>
      <p className="h-note">
        {t(
          "Once a day, sends a count with no identifying information, so we know how many people use PhysiMind. It includes no health data.",
        )}
      </p>
      {gpc && st?.enabled === null ? (
        <p className="h-note">
          {t("Your browser asks sites not to share your data (Global Privacy Control), so this is off until you turn it on.")}
        </p>
      ) : null}
      <h2 className="h-sect">{t("What Was Sent")}</h2>
      {st?.last ? (
        <>
          <p className="h-note">{t("The last count, exactly as it was sent:")}</p>
          <pre className="h-stats-sent">{JSON.stringify(JSON.parse(st.last), null, 2)}</pre>
          <p className="h-note">
            {t(
              "date: the day PhysiMind was used. new: whether it was this device’s first count. month: whether it was the first this month. age: how long since the first count. platform: phone or computer, app or browser. v: the PhysiMind version.",
            )}
          </p>
        </>
      ) : st ? (
        <p className="h-note">{t("Nothing has been sent yet.")}</p>
      ) : failed ? (
        <Failed title={t("Can’t read the data.")} retry={() => void load()} />
      ) : (
        <Placeholder>
          <Bar w="46%" h={20} />
        </Placeholder>
      )}
      <ul className="h-rows" aria-label={t("About")}>
        <li>
          <RowButton icon={<ShieldCheck />} label={t("Privacy")} onClick={() => deps.shell.go("health/privacy")} />
        </li>
      </ul>
    </div>
  );
}
