/* 看板、开始后的页、待认领、设备码。pol 加的一处：本城还没收下的场次，在那一行上标「未送出」（v02/unsent.tsx）。 */
import { useCallback, useEffect, useRef, useState } from "react";
import { publicUrl } from "../../v02/lib/address.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { qr } from "../../v02/lib/ui.js";
import { AlertDialog } from "../../v02/ui/alert-dialog.tsx";
import { Button } from "../../v02/ui/button.tsx";
import { Unsent } from "../../v02/unsent.tsx";
import type { Ctx } from "./ctx.ts";
import type { BoardLine, Session } from "./lib/health/desk/desk.ts";
import { deviceCodePath, selfDevices } from "./lib/health/desk/model.ts";
import type { Seen } from "./lib/health/desk/recent.ts";
import { decodeIdentity } from "./lib/health/proto/qr.ts";
import { Group, Header, Note, Row, Tabs } from "./parts.tsx";
import { scanOnce } from "./scan.ts";
import { useStop } from "./stop.tsx";
import { failText } from "./text.ts";

const t = domain("health-desk");

function Line({ c, l, room, ask }: { c: Ctx; l: BoardLine; room?: boolean; ask: (uid: string, session: string, room: boolean) => void }) {
  const o = l.open;
  return (
    <Row
      name={l.name}
      tone={o ? "busy" : "free"}
      meta={
        o ? (
          <>
            <span>{room ? t("入住中 · {name}", { name: c.label(o.uid) }) : t("检测中 · {name}", { name: c.label(o.uid) })}</span>{" "}
            <span>{room ? t("退房 {time}", { time: fmt.stamp(o.until) }) : t("到 {time}", { time: fmt.time(o.until) })}</span> <Unsent pending={o.pending} />
          </>
        ) : (
          <>
            <span>{t("空闲")}</span> {l.self ? <span>{t("开放自助")}</span> : null}
          </>
        )
      }
    >
      {o ? (
        <Button variant="ghost" onClick={() => ask(o.uid, o.session, !!room)}>
          {room ? t("退房") : t("结束")}
        </Button>
      ) : null}
    </Row>
  );
}

export function BoardScreen({ c, err }: { c: Ctx; err: string | null }) {
  const b = c.board;
  const { ask, dialog } = useStop(c);
  const uids = b ? [...b.devices, ...b.rooms].flatMap((l) => (l.open ? [l.open.uid] : [])) : [];
  const key = uids.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, runs again only when the people on the board change
  useEffect(() => c.want(uids), [key]);
  const [seen, setSeen] = useState<Seen[]>([]);
  const loadSeen = useCallback(
    () =>
      void c.recent
        .list()
        .then(setSeen)
        .catch(() => setSeen([])),
    [c.recent],
  );
  useEffect(loadSeen, [loadSeen]);
  const seenKey = seen.map((s) => s.uid).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, runs again only when the people read lately change
  useEffect(() => c.want(seen.map((s) => s.uid)), [seenKey]);
  const scanCustomer = () =>
    scanOnce(c.os, t("扫码"), t("对准顾客应用里的身份码"), async (code) => {
      if (!decodeIdentity(code)) return failText("qr");
      const r = await c.desk.who(code);
      if (!r.ok) return failText(r.code);
      await c.recent.add(code).catch(() => {});
      c.go({ k: "customer", qr: code, who: r.body });
      return true;
    });
  /** 从最近扫码里点一位：照扫码之后一样先看他的历史和空闲设备。码失效（顾客换了手机）就丢掉，请重新扫 */
  const again = async (s: Seen) => {
    const r = await c.desk.who(s.qr);
    if (r.ok) return c.go({ k: "customer", qr: s.qr, who: r.body });
    if (r.code === "unknown") {
      await c.recent.remove(s.uid).catch(() => {});
      loadSeen();
      return c.os.toast(t("身份码已失效，请顾客重新出示并扫码"), true);
    }
    c.fail(r.code);
  };
  return (
    <>
      <Header title={c.os.title()} top>
        {c.admin ? (
          <Button variant="ghost" aria-label={t("授权使用者")} onClick={() => c.go({ k: "staff" })}>
            {t("授权")}
          </Button>
        ) : null}
        <Button variant="primary" onClick={scanCustomer}>
          {t("扫码")}
        </Button>
      </Header>
      {err ? <Note strong>{failText(err)}</Note> : null}
      {seen.length ? (
        <Group title={t("最近扫码")}>
          {seen.slice(0, 5).map((s) => (
            <Row key={s.uid} name={c.label(s.uid)} meta={<span>{t("{time} 扫码", { time: fmt.stamp(s.at) })}</span>}>
              <Button variant="ghost" onClick={() => void again(s)}>
                {t("继续")}
              </Button>
            </Row>
          ))}
        </Group>
      ) : null}
      {b?.pending.length ? (
        <Button variant="ghost" className="dk-banner" onClick={() => c.go({ k: "pending" })}>
          <span>{t("{n} 份结果待认领", { n: fmt.number(b.pending.length) })}</span>
          <span className="dk-num">{b.pending.length}</span>
        </Button>
      ) : null}
      {!b ? (
        <Note>{t("正在读取…")}</Note>
      ) : (
        <>
          <Group title={t("检测设备")}>
            {b.devices.length ? (
              b.devices.map((l) => <Line key={l.id} c={c} l={l} ask={(uid, s) => ask({ uid, session: s, room: false })} />)
            ) : (
              <Note>{t("暂无设备")}</Note>
            )}
          </Group>
          {b.rooms.length ? (
            <Group title={t("睡眠屋")}>
              {b.rooms.map((l) => (
                <Line key={l.id} c={c} l={l} room ask={(uid, s) => ask({ uid, session: s, room: true })} />
              ))}
            </Group>
          ) : null}
        </>
      )}
      {dialog}
      <Tabs at="board" pending={b?.pending.length ?? 0} go={c.go} />
    </>
  );
}

/** 开始检测以后（或从顾客页点「查看」）：短码大字，自动结束时刻，结束检测。 */
export function RunningScreen({ c, session }: { c: Ctx; session: Session }) {
  const room = !session.device;
  const id = (session.device ?? session.room) as string;
  const line = [...(c.board?.devices ?? []), ...(c.board?.rooms ?? [])].find((l) => l.id === id);
  /* 进来以后看板又刷新过一次，而且这个场次不在了，才算已结束（刚开始时看板还是旧的） */
  const entered = useRef(Date.now());
  const live = c.boardAt <= entered.current || line?.open?.session === session.session;
  const { ask, dialog } = useStop(c, c.home);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, reads the note again only for another person
  useEffect(() => c.want([session.uid]), [session.uid]);
  return (
    <>
      <Header title={room ? t("睡眠屋入住") : t("开始检测")} back={c.home} />
      <div className="dk-center">
        <p className="dk-who">{t("{place} · {name}", { place: line?.name ?? id, name: c.label(session.uid) })}</p>
        {room ? (
          <p className="dk-sub">{t("退房时刻 {time}", { time: fmt.stamp(session.until) })}</p>
        ) : (
          <>
            <div className="dk-code" role="img" aria-label={t("短码")}>
              {session.code}
            </div>
            <p className="dk-sub">{t("请将这 6 位数填入设备软件的患者编号")}</p>
            <p className="dk-sub">{t("自动结束时刻 {time}", { time: fmt.stamp(session.until) })}</p>
            <div className="dk-card">
              <p className="dk-sub">{t("设备软件没有患者编号栏的，不用填；系统按检测时刻对应，请保持设备时钟准确")}</p>
            </div>
          </>
        )}
        {live ? (
          <Button variant="danger" className="dk-block" onClick={() => ask({ uid: session.uid, session: session.session, room })}>
            {room ? t("退房") : t("结束检测")}
          </Button>
        ) : (
          <Note>{t("已结束")}</Note>
        )}
      </div>
      {dialog}
    </>
  );
}

/** 待认领：只看得到设备、时刻和线索，看不到检测值 */
export function PendingScreen({ c }: { c: Ctx }) {
  const b = c.board;
  const name = (id: string) => b?.devices.find((d) => d.id === id)?.name ?? id;
  /* 扫到顾客的码以后不立刻指定：先弹确认，写明设备、时刻、线索和顾客（备注）。错配比漏配严重（需求 1.4） */
  const [asking, setAsking] = useState<{ id: string; code: string } | null>(null);
  const claim = (id: string) =>
    scanOnce(c.os, t("认领结果"), t("请扫描要指定的顾客的身份码"), async (code) => {
      if (!decodeIdentity(code)) return failText("qr");
      /* 在粘贴框里按回车确认时，同一次按键的后续事件会落到刚出现的确认框的「取消」上，把它关掉（真浏览器里见过）：等这一次按键过去再弹 */
      setTimeout(() => setAsking({ id, code }), 300);
      return true;
    });
  const confirm = async (a: { id: string; code: string }) => {
    const r = await c.act(`claim:${a.id}:${a.code}`, (o) => c.desk.claim(a.id, a.code, o));
    if (!r.ok) {
      if (r.code === "gone") c.refresh();
      return c.fail(r.code, "claim");
    }
    c.refresh();
  };
  const item = asking ? b?.pending.find((p) => p.id === asking.id) : undefined;
  const who = asking ? c.label(decodeIdentity(asking.code)?.uid ?? "") : "";
  const dialog =
    asking && item ? (
      <AlertDialog
        open
        onOpenChange={(open) => !open && setAsking(null)}
        title={t("指定给{name}？", { name: who, $key: true })}
        description={t("{device} · {time}，线索：{hint}", { device: name(item.device), time: fmt.stamp(item.at), hint: item.hint, $key: true })}
        cancelLabel={t("取消")}
        actionLabel={t("指定")}
        onAction={() => void confirm(asking)}
      />
    ) : null;
  return (
    <>
      <Header title={t("待认领")} top />
      {!b ? (
        <Note>{t("正在读取…")}</Note>
      ) : b.pending.length ? (
        <div className="dk-list">
          {b.pending.map((p) => (
            <Row key={p.id} name={t("{device} · {time}", { device: name(p.device), time: fmt.stamp(p.at) })} meta={t("线索：{hint}", { hint: p.hint })}>
              <Button variant="primary" onClick={() => claim(p.id)}>
                {t("认领")}
              </Button>
            </Row>
          ))}
        </div>
      ) : null}
      {b && !b.pending.length ? <Note>{t("暂无待认领的结果")}</Note> : null}
      <Note>{t("待认领的结果保留 3 天，只显示设备、时刻和线索，不显示检测值")}</Note>
      {dialog}
      <Tabs at="pending" pending={b?.pending.length ?? 0} go={c.go} />
    </>
  );
}

/** 设备码：只列开放自助的设备，网址是 publicUrl，不写死域名 */
export function CodesScreen({ c }: { c: Ctx }) {
  const list = c.board ? selfDevices(c.board) : [];
  const key = list.map((d) => d.id).join();
  const [svgs, setSvgs] = useState<Record<string, string>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, runs again only when the list of devices changes
  useEffect(() => {
    let dead = false;
    void Promise.all(list.map(async (d) => [d.id, await qr(publicUrl(deviceCodePath(d.id)))] as const)).then(
      (all) => !dead && setSvgs(Object.fromEntries(all)),
    );
    return () => {
      dead = true;
    };
  }, [key]);
  return (
    <>
      <Header title={t("设备码")} top />
      {!c.board ? (
        <Note>{t("正在读取…")}</Note>
      ) : list.length ? (
        <>
          <div className="dk-codes">
            {list.map((d) => (
              <figure key={d.id} className="dk-codecard">
                <figcaption>{t("{name} · 自助", { name: d.name })}</figcaption>
                <div className="dk-qr">{svgs[d.id] ? <Raw html={svgs[d.id] as string} /> : null}</div>
              </figure>
            ))}
          </div>
          <Note>{t("贴在设备旁，顾客用系统相机扫描后打开自助页")}</Note>
          <Button variant="primary" className="dk-block dk-noprint" onClick={() => window.print()}>
            {t("打印")}
          </Button>
        </>
      ) : (
        <Note>{t("暂无开放自助的设备")}</Note>
      )}
      <Tabs at="codes" pending={c.board?.pending.length ?? 0} go={c.go} />
    </>
  );
}
