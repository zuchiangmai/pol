/* 扫码之后的页：备注、用过的设备、空闲的设备点「开始」、入住、手动提交、补发。 */
import { useEffect, useRef, useState } from "react";
import { domain, fmt, lang } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button.tsx";
import { DatePicker } from "../../v02/ui/date-picker.tsx";
import { Input } from "../../v02/ui/input.tsx";
import { TimePicker } from "../../v02/ui/time-picker.tsx";
import type { Ctx } from "./ctx.ts";
import { checkout, dayKey, openFor, usedDevices } from "./lib/health/desk/model.ts";
import { NOTE_MAX } from "./lib/health/desk/notes.ts";
import { decodeIdentity } from "./lib/health/proto/qr.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { scanOnce } from "./scan.ts";
import { failText } from "./text.ts";

const t = domain("health-desk");

export function CustomerScreen({ c, qr, who }: { c: Ctx; qr: string; who: import("./lib/health/desk/desk.ts").Who }) {
  const uid = who.uid;
  const [busy, setBusy] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, reads the note again only for another person
  useEffect(() => c.want([uid]), [uid]);
  const b = c.board;
  const used = usedDevices(who, b?.devices ?? []);
  const start = async (device: string) => {
    if (busy) return;
    setBusy(device);
    const r = await c.act(`start:${qr}:${device}`, (o) => c.desk.start(qr, { device }, o));
    setBusy("");
    c.refresh();
    if (!r.ok) return c.fail(r.code, "start");
    c.go({ k: "running", qr, session: r.body });
  };
  const seen = (kind: "device" | "room", id: string) => openFor(who, kind, id);
  return (
    <>
      <Header title={t("顾客")} back={c.home} />
      <div className="dk-pad">
        <Input
          label={t("备注（仅存于本机，不联网）")}
          placeholder={c.label(uid)}
          maxLength={NOTE_MAX}
          value={c.noteOf(uid)}
          onChange={(e) => c.setNote(uid, e.target.value)}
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
                      <Button variant="ghost" onClick={() => c.go({ k: "running", qr, session: mine })}>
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
                    <Button variant="ghost" onClick={() => c.go({ k: "running", qr, session: mine })}>
                      {t("查看")}
                    </Button>
                  ) : null
                ) : (
                  <Button variant="ghost" onClick={() => c.go({ k: "checkin", qr, uid, room: r.id })}>
                    {t("入住")}
                  </Button>
                )}
              </Row>
            );
          })}
        </Group>
        <div className="dk-actions">
          <Button variant="ghost" onClick={() => c.go({ k: "submit", qr, uid })}>
            {t("手动提交结果")}
          </Button>
          <Button variant="ghost" onClick={() => c.go({ k: "reissue", qr, uid })}>
            {t("补发")}
          </Button>
        </div>
      </div>
    </>
  );
}

/** 补发：限制写在前面，免得答应顾客做不到的事。掃新身份碼確認是本人。 */
export function ReissueScreen({ c, qr, uid }: { c: Ctx; qr: string; uid: string }) {
  const scanNew = () =>
    scanOnce(c.os, t("扫新的身份码"), t("请顾客在新设备上打开身份码"), async (code) => {
      const id = decodeIdentity(code);
      if (!id) return failText("qr");
      if (id.uid !== uid) return t("这张身份码和当前顾客不是同一个身份。顾客换了手机后，要先在新手机上恢复原来的身份，才能补发");
      const r = await c.act(`reissue:${code}`, (o) => c.desk.reissue(code, o));
      if (!r.ok) return failText(r.code);
      c.os.toast(t("已补发"));
      /* 后端一直认旧码（一个身份可以有多把公钥）：最近扫码要换成新码，否则之后点「继续」开的场次还封给旧手机（数据流分析 2026-11-16） */
      await c.recent.add(code).catch(() => {});
      void c.customer(code);
      return true;
    });
  return (
    <>
      {/* 从顾客页点进来：返回回到这位顾客（和手动提交一样） */}
      <Header title={t("补发")} back={() => void c.customer(qr)} />
      <div className="dk-pad">
        <div className="dk-card">
          <b>{t("顾客换了手机")}</b>
          <p className="dk-sub">{t("请顾客在新手机上打开身份码，扫描并确认是本人")}</p>
          <p className="dk-sub">{t("近 3 天自动采集的结果将加密发送至新设备", { $key: true })}</p>
          <p className="dk-sub">{t("进行中的检测也改用新码")}</p>
        </div>
        <div className="dk-card">
          <b>{t("无法补发的结果")}</b>
          <p className="dk-sub">{t("超过 3 天的结果；手动提交的结果，因无明文留存，需重新录入")}</p>
        </div>
        <Button variant="primary" className="dk-block" onClick={scanNew}>
          {t("扫新的身份码")}
        </Button>
      </div>
    </>
  );
}

/** 睡眠屋入住：退房时刻必填，没有预设值 */
export function CheckInScreen({ c, qr, uid, room }: { c: Ctx; qr: string; uid: string; room?: string }) {
  const [pick, setPick] = useState(room ?? "");
  const [day, setDay] = useState("");
  const [hm, setHm] = useState("");
  const [busy, setBusy] = useState(false);
  const rooms = c.board?.rooms ?? [];
  const when = checkout(day, hm, c.now());
  const ok = !!pick && when.ok;
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, reads the note again only for another person
  useEffect(() => c.want([uid]), [uid]);
  const submit = async () => {
    if (!ok || !when.ok || busy) return;
    setBusy(true);
    const until = when.until;
    const r = await c.act(`room:${qr}:${pick}:${until}`, (o) => c.desk.start(qr, { room: pick, until }, o));
    if (live.current) setBusy(false);
    c.refresh();
    if (!r.ok) return c.fail(r.code, "room");
    /* 这位顾客已经住进这个房间（上一次其实成功了，只是网络出错）：后端回原来的场次，退房时刻不改。说清楚，别当成功 */
    if (r.body.until !== until) {
      c.os.toast(t("这个房间已经入住，退房时刻仍是 {when}。要改请先退房再入住", { when: fmt.stamp(r.body.until) }), true);
      return c.go({ k: "running", qr, session: r.body });
    }
    c.home();
  };
  return (
    <>
      <Header title={t("睡眠屋入住")} back={() => void c.customer(qr)} />
      <div className="dk-pad">
        <p className="dk-who">{c.label(uid)}</p>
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
              from={dayKey(c.now())}
              value={day}
              onChange={setDay}
              invalid={!!day && !when.ok && when.code === "past"}
            />
            <TimePicker aria-label={t("退房时间")} lang={lang()} value={hm} onChange={setHm} />
          </div>
          {when.ok || (!day && !hm) ? null : <p className="dk-err">{when.code === "past" ? t("退房时刻须晚于当前时刻") : t("请先填写退房日期和时间")}</p>}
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
