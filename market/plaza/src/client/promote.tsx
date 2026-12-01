import type { EntryProps } from "@pol/ui";
import type {} from "@pol-market/events";
import { type ReactNode, useMemo, useState } from "react";
import type { Plaza, ShowcaseEvent } from "../model.ts";
import type { PlazaFace } from "./page.tsx";
import "./plaza.css";
import { rulesOf } from "./rules.ts";

/** Where one event stands on the city's plaza, as the sheet tells its host. */
export type Exposure =
  | { readonly key: "pinned"; readonly event: ShowcaseEvent }
  | { readonly key: "shown"; readonly event: ShowcaseEvent; readonly by: "curator" | "rule" | "media"; readonly rule: string }
  | { readonly key: "hidden"; readonly series: boolean }
  | { readonly key: "passed"; readonly event: ShowcaseEvent }
  | { readonly key: "coming" }
  | { readonly key: "none" };

/** Where event `id` stands on `p`: pinned, shown and why, hidden by a curator, a candidate not picked, coming soon, or not there. */
export function exposureOf(
  p: Pick<Plaza, "events" | "coming" | "config"> & { readonly hidden?: Plaza["hidden"] | undefined },
  id: string,
): Exposure {
  const event = p.events.find((e) => e.id === id);
  if (event?.pinned) return { key: "pinned", event };
  const hid = p.hidden?.find((h) => h.id === id);
  if (hid || event?.explicit === "hidden" || event?.explicit === "series-hidden")
    return { key: "hidden", series: hid ? hid.series : event?.explicit === "series-hidden" };
  if (event?.shown) {
    if (event.explicit === "shown") return { key: "shown", event, by: "curator", rule: "" };
    const rule = event.ruleId ? rulesOf(p.config).find((r) => r.id === event.ruleId) : undefined;
    return rule ? { key: "shown", event, by: "rule", rule: rule.label } : { key: "shown", event, by: "media", rule: "" };
  }
  if (event) return { key: "passed", event };
  if (p.coming.some((e) => e.id === id)) return { key: "coming" };
  return { key: "none" };
}

/** What 广场's line in 活动's 宣发与分享 sheet is given. */
export type ShowcaseProps = EntryProps<"events.promote", PlazaFace, never, "plaza">;

/** The event's line on the city's plaza in its 宣发与分享 sheet: shown or pinned and why, with a curator's usual actions. */
export function EventShowcase({ sub, surface, usePlaza, useCity, show, pin, toast, t }: ShowcaseProps): ReactNode {
  const loaded = usePlaza((x) => x.loaded);
  const city = usePlaza((x) => x.city?.id ?? "");
  const mine = usePlaza((x) => x.mine);
  const events = usePlaza((x) => x.events);
  const hidden = usePlaza((x) => x.hidden);
  const coming = usePlaza((x) => x.coming);
  const config = usePlaza((x) => x.config);
  const did = useCity((c) => c.did);
  const closed = useCity((c) => c.closed !== undefined);
  const [busy, setBusy] = useState(false);
  const x = useMemo(() => exposureOf({ events, hidden, coming, config }, sub), [events, hidden, coming, config, sub]);
  if (surface !== "prepare" || !loaded || city === "" || city !== did) return null;
  const run = async (fn: () => Promise<boolean>): Promise<void> => {
    setBusy(true);
    try {
      if (!(await fn())) toast(t("没有保存，请再试一次"), true);
    } catch {
      toast(t("没有保存，请再试一次"), true);
    } finally {
      setBusy(false);
    }
  };
  const act = (label: string, fn: () => Promise<boolean>): ReactNode => (
    <button key={label} type="button" className="link" disabled={busy} onClick={() => void run(fn)}>
      {label}
    </button>
  );
  const shown = [act(t("置顶"), () => pin(sub, true)), act(t("从广场隐藏"), () => show(sub, false))];
  const line: { readonly tag: string; readonly cls: string; readonly why: string; readonly acts: readonly ReactNode[] } =
    x.key === "pinned"
      ? { tag: t("已置顶"), cls: "ok", why: t("策展人置顶在广场头条"), acts: [act(t("取消置顶"), () => pin(sub, false))] }
      : x.key === "shown"
        ? {
            tag: t("广场展示中"),
            cls: "ok",
            why:
              x.by === "curator"
                ? t("策展人选中")
                : x.by === "rule"
                  ? t("自动挑选：符合「{rule}」", { rule: x.rule })
                  : t("自动挑选：本场有现场照片或资料"),
            acts: shown,
          }
        : x.key === "hidden"
          ? {
              tag: t("已隐藏"),
              cls: "",
              why: x.series ? t("策展人隐藏了这个系列") : t("策展人从广场隐藏了这一场"),
              acts: [act(t("恢复展示"), () => show(sub, true))],
            }
          : x.key === "passed"
            ? {
                tag: t("未展示"),
                cls: "",
                why: config.mode === "manual" ? t("广场为手动挑选，等策展人选中") : t("这次自动挑选没有选中"),
                acts: [act(t("在广场展示"), () => show(sub, true))],
              }
            : x.key === "coming"
              ? { tag: t("近期日程"), cls: "soft", why: t("出现在广场的近期日程"), acts: [] }
              : { tag: t("未展示"), cls: "", why: t("公开且通过审核的活动会出现在广场的近期日程"), acts: [] };
  const acts = mine && !closed ? line.acts : [];
  return (
    <div className="pz-promote">
      <p className="pz-promote-head">
        <b>{t("广场")}</b>
        <span className={`ev-tag ${line.cls}`}>{line.tag}</span>
      </p>
      <p className="ev-small">{line.why}</p>
      {acts.length > 0 ? <p className="pz-promote-acts">{acts}</p> : null}
    </div>
  );
}
