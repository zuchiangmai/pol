import { recordCodeMap, recordSlug } from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useState } from "react";
import type { PoapDrop, PoapModel, PoapSnap } from "../model.ts";
import { Keepsake, poapHue, stampDate } from "./keepsake.tsx";
import "./poap.css";

/** Dependencies injected into the `events.poap` slot component. */
export interface EventPoapFace {
  readonly hooks: { readonly poap: Source<PoapSnap> };
  readonly claim: PoapModel["claim"];
}

type EventPoapProps = MainProps<EventPoapFace, "poap"> & {
  readonly sub: string;
  readonly variant?: "public" | "manage";
};

function DropArtwork({
  drop,
  cityName,
  useFile,
  off,
  size = "sm",
}: {
  readonly drop: PoapDrop;
  readonly cityName: string;
  readonly useFile: EventPoapProps["useFile"];
  readonly off: boolean;
  readonly size?: "" | "sm";
}): ReactNode {
  const src = useFile(drop.image?.cid ?? "", drop.image?.type ?? "") ?? "";
  const dt = stampDate(drop.eventStart || drop.at);
  return (
    <Keepsake
      frame={drop.frame}
      src={src}
      band={cityName}
      no={dt.short}
      off={off}
      size={size}
      date={{ place: cityName, title: drop.title, date: dt.full, h: poapHue(drop.id) }}
    />
  );
}

/** Slot block rendered on event public, ticket, edit, and manage pages via `events.poap`. */
export function EventPoapSlot({ sub, variant = "public", usePoap, useFile, claim, go, toast, t }: EventPoapProps): ReactNode {
  const snap = usePoap((s) => s);
  const [codes, setCodes] = useState<Readonly<Record<string, string>>>({});
  const [busyId, setBusyId] = useState("");

  const dropCodes = useMemo(() => recordCodeMap(snap.drops.map((d) => d.id)), [snap.drops]);
  const evCodes = useMemo(() => recordCodeMap(snap.events.map((e) => e.id)), [snap.events]);

  if (!snap.loaded) return null;
  const cityName = snap.city?.name ?? "";
  const drops = snap.drops.filter((d) => d.event === sub);
  const ev = snap.events.find((e) => e.id === sub);

  if (variant === "manage") {
    if (!ev?.canManage && !drops.some((d) => d.canManage)) return null;
    const evParam = recordSlug(sub, ev?.title ?? "", evCodes);
    return (
      <section className="poap-slot-card" aria-label={t("活动纪念章（POAP）")}>
        <div className="poap-slot-head">
          <h4>{t("活动纪念章（POAP）")}</h4>
          <Button onClick={() => go(`/poap/new?event=${encodeURIComponent(evParam)}`)}>
            {drops.length ? t("新增一枚") : t("发行活动纪念章")}
          </Button>
        </div>
        {drops.length ? (
          drops.map((drop) => (
            <div key={drop.id} className="poap-slot-row">
              <DropArtwork drop={drop} cityName={cityName} useFile={useFile} off={!drop.active} size="sm" />
              <div className="poap-card-body">
                <strong>{drop.title}</strong>
                <p className="poap-meta">
                  {drop.mode === "checkin" ? t("签到后领取") : drop.mode === "secret" ? t("口令 / 扫码领取") : t("手动空投")}
                  {" · "}
                  {t("已发放 {n} 枚", { n: drop.holders.length })}
                </p>
                <div className="poap-actions">
                  <Button variant="ghost" onClick={() => go(`/poap/studio/${recordSlug(drop.id, drop.title, dropCodes)}`)}>
                    {t("打开纪念章工作台")}
                  </Button>
                </div>
              </div>
            </div>
          ))
        ) : (
          <p className="poap-meta">{t("尚未为本场配置纪念章，支持签到领取、现场扫码口令与手动空投。")}</p>
        )}
      </section>
    );
  }

  const visible = drops.filter((d) => d.active || d.owned);
  if (visible.length === 0) return null;

  const doClaim = async (drop: PoapDrop): Promise<void> => {
    setBusyId(drop.id);
    try {
      await claim(drop.id, codes[drop.id] ?? "");
      toast(t("已领取纪念章"));
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusyId("");
    }
  };

  return (
    <section className="poap-slot-card" aria-label={t("活动纪念章（POAP）")}>
      <div className="poap-slot-head">
        <h4>{t("活动纪念章（POAP）")}</h4>
        <Button variant="ghost" onClick={() => go("/poap")}>
          {t("打开 POAP")}
        </Button>
      </div>
      {visible.map((drop) => (
        <div key={drop.id} className="poap-slot-row">
          <DropArtwork drop={drop} cityName={cityName} useFile={useFile} off={!drop.owned} size="sm" />
          <div className="poap-card-body">
            <strong>{drop.title}</strong>
            {drop.about ? <p className="poap-meta">{drop.about}</p> : null}
            <div className="poap-pills">
              {drop.owned ? <span className="poap-pill ok">{t("已持有")}</span> : null}
              <Unsent pending={drop.pending} />
              <span className="poap-pill">
                {drop.mode === "checkin" ? t("签到领取") : drop.mode === "secret" ? t("口令 / 扫码") : t("手动空投")}
              </span>
            </div>
            {!drop.owned && drop.active ? (
              drop.mode === "checkin" ? (
                drop.eligible ? (
                  <div className="poap-actions">
                    <Button variant="primary" disabled={busyId === drop.id} onClick={() => void doClaim(drop)}>
                      {t("领取纪念章")}
                    </Button>
                  </div>
                ) : (
                  <p className="poap-meta">{t("完成活动签到后可领取")}</p>
                )
              ) : drop.mode === "secret" ? (
                <div className="poap-claim-row">
                  <input
                    className="poap-input"
                    placeholder={t("输入现场口令")}
                    aria-label={t("输入现场口令")}
                    value={codes[drop.id] ?? ""}
                    onChange={(e) => setCodes((prev) => ({ ...prev, [drop.id]: e.target.value }))}
                  />
                  <Button variant="primary" disabled={busyId === drop.id} onClick={() => void doClaim(drop)}>
                    {t("领取")}
                  </Button>
                </div>
              ) : (
                <p className="poap-meta">{t("由发起人手动空投")}</p>
              )
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}
