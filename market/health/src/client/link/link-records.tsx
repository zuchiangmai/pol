import { domain, fmt } from "@pol/locale/words";
import { ListChecks } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Bar, Placeholder, ValueWait } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { Failed, RowButton, TopBar } from "../parts.tsx";
import type { LinkEntry, Listed } from "./link-log.ts";

const t = domain("health");

function useRecords(deps: Deps): [Listed | null, () => void] {
  const [l, setL] = useState<Listed | null>(null);
  const load = useCallback(async () => setL(await deps.linkRecords.list().catch((): Listed => ({ ok: false }))), [deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return [l, () => void load()];
}

export function LinkRecordsRow({ deps }: { deps: Deps }) {
  const [l] = useRecords(deps);
  return (
    <RowButton
      icon={<ListChecks />}
      label={t("Connection Records")}
      value={l ? l.ok ? fmt.number(l.entries.length) : "—" : <ValueWait />}
      onClick={() => deps.shell.go("health/link/list")}
    />
  );
}

function Entry({ e }: { e: LinkEntry }) {
  const when = fmt.dateTime(e.at);
  return (
    <div className="h-link-rec">
      <p className="h-link-rec-t">{e.dir === "gave" ? t("Handed over from this device") : t("Received from another device")}</p>
      <p className="h-m">
        <span>{when}</span>
        <span>{t("Verification code {code}", { code: e.check })}</span>
      </p>
      {e.dir === "gave" ? <p className="h-m">{t("This device can’t tell whether the other device confirmed.")}</p> : null}
    </div>
  );
}

export function LinkRecords({ deps, back }: { deps: Deps; back: () => void }) {
  const [l, retry] = useRecords(deps);
  return (
    <div className="h-page h-links">
      <TopBar title={t("Connection Records")} back="page" onBack={back} />
      <ul className="h-rows" aria-label={t("Connection Records")}>
        <li>
          <div className="h-link-rec">
            <p className="h-link-rec-t">
              {t("This device")} <span className="h-m">{t("Current")}</span>
            </p>
          </div>
        </li>
        {l?.ok
          ? l.entries.map((e) => (
              <li key={e.id}>
                <Entry e={e} />
              </li>
            ))
          : null}
      </ul>
      {l ? null : (
        <Placeholder>
          <Bar w="52%" h={20} />
        </Placeholder>
      )}
      {l && l.ok && l.entries.length === 0 ? <p className="h-note">{t("No connection records on this device")}</p> : null}
      {l && !l.ok ? <Failed title={t("Couldn’t read the connection records.")} retry={retry} /> : null}
    </div>
  );
}
