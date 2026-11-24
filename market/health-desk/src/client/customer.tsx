/* 扫码之后的页：备注、用过的设备、空闲的设备点「开始」、入住、手动提交、补发。 */

import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { DatePicker } from "@pol/ui-kit/date-picker";
import { Input } from "@pol/ui-kit/input";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { NOTE_MAX } from "../model.ts";
import type { Kit } from "./face.ts";
import { checkout, dayKey, openFor, usedDevices } from "./lib/board.ts";
import type { Who } from "./lib/desk.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { labelOf } from "./text.ts";

export function CustomerScreen({ k, qr, who }: { readonly k: Kit; readonly qr: string; readonly who: Who }): ReactNode {
  const { t, p } = k;
  const uid = who.uid;
  const [busy, setBusy] = useState("");
  const note = p.useNotes((n) => n[uid] ?? "");
  /* 正在打的字：每打一个字就存进本机（模型去掉首尾空白、截到上限），框里留着打的原样 */
  const [draft, setDraft] = useState<string | null>(null);
  const typed = draft ?? note;
  const b = p.useBoard((x) => x.board);
  const used = usedDevices(who, b?.devices ?? []);
  const start = async (device: string): Promise<void> => {
    if (busy) return;
    setBusy(device);
    const r = await p.start(qr, { device });
    setBusy("");
    p.refresh();
    if (!r.ok) return k.fail(r.code, "start");
    k.go({ k: "running", qr, session: r.body });
  };
  const seen = (kind: "device" | "room", id: string) => openFor(who, kind, id);
  return (
    <>
      <Header title={t("顾客")} back={k.home} t={t} />
      <div className="dk-pad">
        <Input
          label={t("备注（仅存于本机，不联网）")}
          placeholder={labelOf(t, { [uid]: typed }, uid)}
          maxLength={NOTE_MAX}
          value={typed}
          onChange={(e) => {
            setDraft(e.target.value);
            void p.setNote(uid, e.target.value);
          }}
        />
        <Group title={t("用过的设备")}>
          {used.length ? (
            <div className="dk-tags">
              {used.map((u) => (
                <span key={`${u.device}:${u.day}`} className="dk-tag">
                  {t("{name} · {day}", { name: u.name, day: u.at === null ? u.day : fmt.date(u.at, "short") })}
                </span>
              ))}
            </div>
          ) : (
            <Note>{t("暂无记录")}</Note>
          )}
        </Group>
        <Group title={t("选择设备开始检测")}>
          {!b ? (
            <Note>{t("正在读取…")}</Note>
          ) : (
            b.devices.map((d) => {
              const mine = seen("device", d.id);
              return (
                <Row key={d.id} name={d.name} meta={d.open ? (mine ? t("本人检测中") : t("检测中，不能选")) : undefined} tone="busy">
                  {d.open ? (
                    mine ? (
                      <Button variant="ghost" onClick={() => k.go({ k: "running", qr, session: mine })}>
                        {t("查看")}
                      </Button>
                    ) : null
                  ) : (
                    <Button variant="primary" disabled={!!busy} onClick={() => void start(d.id)}>
                      {t("开始")}
                    </Button>
                  )}
                </Row>
              );
            })
          )}
          {b?.rooms.map((r) => {
            const mine = seen("room", r.id);
            return (
              <Row key={r.id} name={r.name} meta={r.open ? (mine ? t("本人入住中") : t("已有人入住")) : undefined} tone="busy">
                {r.open ? (
                  mine ? (
                    <Button variant="ghost" onClick={() => k.go({ k: "running", qr, session: mine })}>
                      {t("查看")}
                    </Button>
                  ) : null
                ) : (
                  <Button variant="ghost" onClick={() => k.go({ k: "checkin", qr, uid, room: r.id })}>
                    {t("入住")}
                  </Button>
                )}
              </Row>
            );
          })}
        </Group>
        <div className="dk-actions">
          <Button variant="ghost" onClick={() => k.go({ k: "submit", qr, uid })}>
            {t("手动提交结果")}
          </Button>
        </div>
      </div>
    </>
  );
}

/** 睡眠屋入住：退房时刻必填，没有预设值 */
export function CheckInScreen({
  k,
  qr,
  uid,
  room,
}: {
  readonly k: Kit;
  readonly qr: string;
  readonly uid: string;
  readonly room?: string;
}): ReactNode {
  const { t, p } = k;
  const [pick, setPick] = useState(room ?? "");
  const [day, setDay] = useState("");
  const [hm, setHm] = useState("");
  const [busy, setBusy] = useState(false);
  const rooms = p.useBoard((x) => x.board?.rooms) ?? [];
  const name = p.useNotes((n) => labelOf(t, n, uid));
  const when = checkout(day, hm, p.now());
  const ok = !!pick && when.ok;
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const submit = async (): Promise<void> => {
    if (!ok || !when.ok || busy) return;
    setBusy(true);
    const until = when.until;
    const r = await p.start(qr, { room: pick, until });
    if (live.current) setBusy(false);
    p.refresh();
    if (!r.ok) return k.fail(r.code, "room");
    /* 这位顾客已经住进这个房间（上一次其实成功了，只是网络出错）：后端回原来的场次，退房时刻不改。说清楚，别当成功 */
    if (r.body.until !== until) {
      p.toast(t("这个房间已经入住，退房时刻仍是 {when}。要改请先退房再入住", { when: fmt.stamp(r.body.until) }), true);
      return k.go({ k: "running", qr, session: r.body });
    }
    k.home();
  };
  return (
    <>
      <Header title={t("睡眠屋入住")} back={() => void k.customer(qr)} t={t} />
      <div className="dk-pad">
        <p className="dk-who">{name}</p>
        <div className="dk-field">
          <span className="dk-label">{t("房间")}</span>
          <div className="dk-seg">
            {rooms.map((r) => (
              <Button
                key={r.id}
                variant="ghost"
                className="dk-seg-b"
                aria-pressed={pick === r.id}
                disabled={!!r.open && r.id !== room}
                onClick={() => setPick(r.id)}
              >
                {r.name}
              </Button>
            ))}
          </div>
        </div>
        <div className="dk-field">
          <span className="dk-label">{t("预定退房时刻（必填）")}</span>
          <div className="dk-when">
            <DatePicker
              aria-label={t("退房日期")}
              lang={lang()}
              from={dayKey(p.now())}
              value={day}
              onChange={setDay}
              invalid={!!day && !when.ok && when.code === "past"}
            />
            <TimePicker aria-label={t("退房时间")} lang={lang()} value={hm} onChange={setHm} />
          </div>
          {when.ok || (!day && !hm) ? null : (
            <p className="dk-err">{when.code === "past" ? t("退房时刻须晚于当前时刻") : t("请先填写退房日期和时间")}</p>
          )}
        </div>
        <Note>{t("入住至退房期间的房间数据将加密发送至此顾客", { $key: true })}</Note>
        <Note>{t("未点退房的，到退房时刻自动结束")}</Note>
        <Button variant="primary" className="dk-block" disabled={!ok || busy} onClick={() => void submit()}>
          {t("办理入住")}
        </Button>
      </div>
    </>
  );
}
