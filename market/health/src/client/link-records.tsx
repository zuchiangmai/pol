/* 连接记录（health/link/list，「更多 → 其他设备」进来；方案 A，负责人 2026-11-22 定：只列表，不改名，不移除）。
   只是这台设备自己的记录（link-log.ts）：交出的那条只说明交给了中转，对方确认没有这台不知道；之前的版本没有记。
   每一句都要和实际做法对得上。 */
import { fmt } from "@pol/locale/words";
import { ListChecks } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import type { LinkEntry, Listed } from "./link-log.ts";
import { RowButton, TopBar } from "./parts.tsx";

function useRecords(deps: Deps): Listed | null {
  const [l, setL] = useState<Listed | null>(null);
  const load = useCallback(async () => setL(await deps.linkRecords.list().catch((): Listed => ({ ok: false }))), [deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return l;
}

/** The row in 更多: how many records this device has, — when they can't be read */
export function LinkRecordsRow({ deps, t }: { deps: Deps; t: T }) {
  const l = useRecords(deps);
  return (
    <RowButton
      icon={<ListChecks />}
      label={t("连接记录")}
      value={l ? (l.ok ? fmt.number(l.entries.length) : "—") : null}
      onClick={() => deps.shell.go("health/link/list")}
    />
  );
}

function Entry({ e, t }: { e: LinkEntry; t: T }) {
  const when = fmt.dateTime(e.at);
  return (
    <div className="h-link-rec">
      <p className="h-link-rec-t">{e.dir === "gave" ? t("由这台交出") : t("从另一台接收")}</p>
      <p className="h-m">
        <span>{when}</span>
        <span>{t("核对码 {code}", { code: e.check })}</span>
      </p>
      {e.dir === "gave" ? <p className="h-m">{t("对方是否确认，这台无法知道")}</p> : null}
    </div>
  );
}

export function LinkRecords({ deps, back, t }: { deps: Deps; back: () => void; t: T }) {
  const l = useRecords(deps);
  return (
    <div className="h-page h-links">
      <TopBar title={t("连接记录")} back="page" onBack={back} t={t} />
      <ul className="h-rows" aria-label={t("连接记录")}>
        <li>
          <div className="h-link-rec">
            <p className="h-link-rec-t">
              {t("这台设备")} <span className="h-m">{t("本机")}</span>
            </p>
          </div>
        </li>
        {l?.ok
          ? l.entries.map((e) => (
              <li key={e.id}>
                <Entry e={e} t={t} />
              </li>
            ))
          : null}
      </ul>
      {l?.ok && l.entries.length === 0 ? <p className="h-note">{t("这台设备上没有连接记录")}</p> : null}
      {l && !l.ok ? <p className="h-note">{t("读不出连接记录")}</p> : null}
    </div>
  );
}
