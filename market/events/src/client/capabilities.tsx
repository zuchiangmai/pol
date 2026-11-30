import type { CapabilityId } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { Unsent } from "@pol/ui-kit/unsent";
import { Archive, AudioLines, Captions, DoorOpen, Medal, Megaphone, Mic, QrCode, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CapabilityStatus, CheckinMode } from "../model.ts";
import { CAPABILITY_META } from "./jit.ts";
import type { T } from "./kit.ts";

interface Words {
  readonly title: string;
  readonly sub: string;
  readonly app: string;
}

const WORDS = (t: T): Readonly<Record<CapabilityId, Words>> => ({
  live: { title: t("现场互动"), sub: t("活动当天开放现场，来宾可以发想法和提问"), app: t("现场", { $ctx: "应用名：活动当天的现场互动" }) },
  poap: { title: t("发放电子纪念章"), sub: t("到场的来宾可以领取本场纪念章"), app: t("纪念章") },
  archive: { title: t("收集活动资料"), sub: t("照片、讲稿等资料汇入档案馆"), app: t("档案馆") },
  zutalk: { title: t("实时字幕"), sub: t("把现场发言转写成字幕"), app: "ZuTalk" },
  sola: { title: t("同步到 Social Layer"), sub: t("把本场同步到 Social Layer 的日历"), app: "Social Layer" },
  echo: { title: t("活动回声"), sub: t("会后汇总本场的数据和反馈"), app: t("回声") },
  post: { title: t("发预热与复盘帖"), sub: t("会前预热、会后复盘，一键成帖"), app: t("发布", { $ctx: "应用名：发帖" }) },
  podcast: { title: t("剪辑播客"), sub: t("把现场录音剪成播客"), app: t("播客") },
});

const ICONS: Readonly<Record<CapabilityId, ReactNode>> = {
  live: <DoorOpen aria-hidden />,
  poap: <Medal aria-hidden />,
  archive: <Archive aria-hidden />,
  zutalk: <Captions aria-hidden />,
  sola: <RefreshCw aria-hidden />,
  echo: <AudioLines aria-hidden />,
  post: <Megaphone aria-hidden />,
  podcast: <Mic aria-hidden />,
};

/** What the create and settings pages hand the list of capabilities this event may switch on. */
export interface CapabilityListProps {
  readonly t: T;
  /** Each capability as capabilityStatuses gives it; unavailable ones are not listed. */
  readonly rows: readonly CapabilityStatus[];
  readonly checkin: CheckinMode;
  readonly onCheckin: (mode: CheckinMode) => void;
  readonly onSwitch: (id: CapabilityId, on: boolean) => void;
  /** The person chose to go to the workshop for the app of `id`, after reading what it is for. */
  readonly onInstall: (id: CapabilityId) => void;
  /** The row to put the focus on (coming back from the workshop). */
  readonly focus?: CapabilityId | undefined;
  /** What other apps add to the list (the events.toolbox place), drawn after the plugins with nothing around it. */
  readonly toolbox?: ReactNode;
  /** Whether the switch of `id` was written on this device and not yet kept by the city. */
  readonly unsent?: (id: CapabilityId) => boolean;
}

/**
 * Each capability on its own line: check-in and live first, then the plugins'. One the device has is a switch; one it
 * has not offers to go and install its app, and is never switched on for the person.
 */
export function CapabilityList({
  t,
  rows,
  checkin,
  onCheckin,
  onSwitch,
  onInstall,
  focus,
  toolbox,
  unsent,
}: CapabilityListProps): ReactNode {
  const words = WORDS(t);
  const controls = useRef(new Map<CapabilityId, HTMLButtonElement>());
  const [asking, setAsking] = useState<CapabilityId | null>(null);
  const [back, setBack] = useState<CapabilityId | null>(null);
  useEffect(() => {
    if (focus) controls.current.get(focus)?.focus();
  }, [focus]);
  useEffect(() => {
    if (asking !== null || back === null) return;
    controls.current.get(back)?.focus();
    setBack(null);
  }, [asking, back]);
  const dismiss = (): void => {
    setBack(asking);
    setAsking(null);
  };
  const keep = (id: CapabilityId) => (node: HTMLButtonElement | null) => {
    if (node) controls.current.set(id, node);
    else controls.current.delete(id);
  };
  const listed = rows.filter((r) => r.setup !== "unavailable");
  const line = (r: CapabilityStatus): ReactNode => (
    <CapabilityRow
      key={r.id}
      id={r.id}
      icon={ICONS[r.id]}
      title={words[r.id].title}
      sub={words[r.id].sub}
      unsent={!!unsent?.(r.id)}
      control={
        r.setup === "ready" ? (
          <Switch ref={keep(r.id)} aria-label={words[r.id].title} checked={r.enabled} onCheckedChange={(on) => onSwitch(r.id, on)} />
        ) : (
          <button ref={keep(r.id)} type="button" data-variant="secondary" className="ui-button ev-cap-get" onClick={() => setAsking(r.id)}>
            {t("去启用")}
          </button>
        )
      }
    />
  );
  const asked = asking ? words[asking] : null;
  return (
    <div className="ev-caps">
      <section className="ev-cap-group" aria-label={t("基础功能")}>
        <h5 className="ev-cap-group-h">{t("基础功能")}</h5>
        <Checkin t={t} mode={checkin} onChange={onCheckin} />
        {listed.filter((r) => CAPABILITY_META[r.id].group === "basic").map(line)}
      </section>
      <section className="ev-cap-group" aria-label={t("插件功能")}>
        <h5 className="ev-cap-group-h">{t("插件功能")}</h5>
        {listed.filter((r) => CAPABILITY_META[r.id].group === "plugin").map(line)}
        {toolbox}
      </section>
      <Sheet
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
        title={asked ? t("启用「{title}」", { title: asked.title }) : ""}
        description={asked ? t("需要先在工坊安装「{app}」。装好后会回到这里，已填的内容都在，开不开由你决定。", { app: asked.app }) : ""}
        closeLabel={t("关闭")}
        className="ev-sheet ev-jit"
        actions={
          <>
            <Button variant="ghost" onClick={dismiss}>
              {t("暂不")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const id = asking;
                setAsking(null);
                if (id) onInstall(id);
              }}
            >
              {t("前往工坊启用")}
            </Button>
          </>
        }
      />
    </div>
  );
}

function CapabilityRow({
  id,
  icon,
  title,
  sub,
  control,
  more,
  unsent = false,
}: {
  readonly id: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly sub: string;
  readonly control: ReactNode;
  readonly more?: ReactNode;
  readonly unsent?: boolean;
}): ReactNode {
  return (
    <div className="ev-cap" data-cap={id}>
      <span className="ev-cap-i">{icon}</span>
      <span className="ev-cap-b">
        <b className="ev-cap-t">
          {title}
          <Unsent pending={unsent} />
        </b>
        <span className="ev-cap-sub">{sub}</span>
      </span>
      <span className="ev-cap-c">{control}</span>
      {more ? <div className="ev-cap-more">{more}</div> : null}
    </div>
  );
}

function Checkin({
  t,
  mode,
  onChange,
}: {
  readonly t: T;
  readonly mode: CheckinMode;
  readonly onChange: (m: CheckinMode) => void;
}): ReactNode {
  const on = mode !== "off";
  const pick = (m: CheckinMode, label: string): ReactNode => (
    <button type="button" aria-pressed={mode === m} className={mode === m ? "on" : undefined} onClick={() => onChange(m)}>
      {label}
    </button>
  );
  return (
    <CapabilityRow
      id="checkin"
      icon={<QrCode aria-hidden />}
      title={t("开启签到")}
      sub={
        mode === "self"
          ? t("来宾扫现场二维码自助签到，无需发起人确认")
          : mode === "host"
            ? t("来宾出示动态门票码，由发起人扫码核验")
            : t("默认关闭；需要统计到场或现场核验时按需开启")
      }
      control={<Switch aria-label={t("开启签到")} checked={on} onCheckedChange={(next) => onChange(next ? "self" : "off")} />}
      more={
        on ? (
          <fieldset className="ev-scope-seg" aria-label={t("签到方式")}>
            {pick("self", t("自助扫码"))}
            {pick("host", t("主办核验"))}
          </fieldset>
        ) : null
      }
    />
  );
}
