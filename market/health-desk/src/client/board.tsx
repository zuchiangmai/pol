/* 看板、开始后的页、待认领、设备码。 */
import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DeskSeen } from "../model.ts";
import type { Kit, QrFigure, T } from "./face.ts";
import { fdRow, selfDevices } from "./lib/board.ts";
import type { BoardLine, Session } from "./lib/desk.ts";
import { decodeIdentity } from "./lib/qr.ts";
import { Group, Header, Note, Row, Tabs } from "./parts.tsx";
import { Scan, type ScanAsk } from "./scan.tsx";
import { useStop } from "./stop.tsx";
import { failText, labelOf } from "./text.ts";

/** pol: a ForceDecks device: customers start it themselves, so the board only shows how it stands and who holds it;
    held over an hour shows red (someone may have left the recording screen open) */
function FdLineRow({
  l,
  now,
  t,
}: {
  readonly l: BoardLine & { fd: NonNullable<BoardLine["fd"]> };
  readonly now: number;
  readonly t: T;
}): ReactNode {
  const r = fdRow(l.fd, now);
  const mins = r.held === null ? 0 : Math.floor(r.held / 60_000);
  /* why it can't be used, when the Windows side says (no_plate: the plates aren't plugged in or switched on) */
  const down = r.state === "unavailable" ? (l.fd.detail === "no_plate" ? t("VALD ForceDecks 未连接或未开机") : t("不可用")) : null;
  return (
    <Row
      name={l.name}
      /* a fault while someone holds it needs staff now: red */
      tone={r.long || (down && r.label) ? "late" : r.state === "available" ? "free" : r.state === "in_use" ? "busy" : "plain"}
      meta={
        r.label ? (
          <>
            {down ? (
              <>
                <span>{down}</span>{" "}
              </>
            ) : null}
            <span>{t("检测中 · {name}", { name: r.label })}</span> <span>{t("已用 {n} 分钟", { n: fmt.number(mins) })}</span>
            {r.long ? (
              <>
                {" "}
                <span>{t("超过 1 小时，请到设备上回到 Profiles 列表")}</span>
              </>
            ) : null}
          </>
        ) : (
          <span>{r.state === "available" ? t("空闲") : r.state === "in_use" ? t("使用中") : down}</span>
        )
      }
    />
  );
}

function Line({
  l,
  room,
  ask,
  notes,
  now,
  t,
}: {
  readonly l: BoardLine;
  readonly room?: boolean;
  readonly ask: (uid: string, session: string, room: boolean) => void;
  readonly notes: Readonly<Record<string, string>>;
  readonly now: number;
  readonly t: T;
}): ReactNode {
  if (l.fd) return <FdLineRow l={{ ...l, fd: l.fd }} now={now} t={t} />;
  const o = l.open;
  return (
    <Row
      name={l.name}
      tone={o ? "busy" : "free"}
      meta={
        o ? (
          <>
            <span>
              {room ? t("入住中 · {name}", { name: labelOf(t, notes, o.uid) }) : t("检测中 · {name}", { name: labelOf(t, notes, o.uid) })}
            </span>{" "}
            <span>{room ? t("退房 {time}", { time: fmt.stamp(o.until) }) : t("到 {time}", { time: fmt.time(o.until) })}</span>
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

/** The scan sheet over a screen, when one is open. */
function ScanOver({ k, scan, close }: { readonly k: Kit; readonly scan: ScanAsk | null; readonly close: () => void }): ReactNode {
  return scan ? <Scan ask={scan} close={close} lens={k.p.lens} now={k.p.now} t={k.t} /> : null;
}

export function BoardScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const b = p.useBoard((x) => x.board);
  const err = p.useBoard((x) => x.err);
  const notes = p.useNotes((n) => n);
  const seen = p.useRecent((r) => r);
  const { ask, dialog } = useStop(k);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  const scanCustomer = (): void =>
    setScan({
      title: t("扫码"),
      hint: t("对准顾客应用里的身份码"),
      async take(code) {
        if (!decodeIdentity(code)) return failText(t, "qr");
        const r = await p.who(code);
        if (!r.ok) return failText(t, r.code);
        await p.addRecent(code).catch(() => {});
        k.go({ k: "customer", qr: code, who: r.body });
        return true;
      },
    });
  /** 从最近扫码里点一位：照扫码之后一样先看他的历史和空闲设备。码失效（顾客换了手机）就丢掉，请重新扫 */
  const again = async (s: DeskSeen): Promise<void> => {
    const r = await p.who(s.qr);
    if (r.ok) return k.go({ k: "customer", qr: s.qr, who: r.body });
    if (r.code === "unknown") {
      await p.dropRecent(s.uid).catch(() => {});
      return p.toast(t("身份码已失效，请顾客重新出示并扫码"), true);
    }
    k.fail(r.code);
  };
  const switcher = p.renderFactorySlot("city.switcher", {
    title: k.title,
    picture: { app: { icon: "p-asklepios", color: "teal" } },
    named: false,
  });
  return (
    <>
      <Header title={k.title} top switcher={switcher} t={t}>
        {k.admin ? (
          <Button variant="ghost" aria-label={t("授权使用者")} onClick={() => k.go({ k: "staff" })}>
            {t("授权")}
          </Button>
        ) : null}
        <Button variant="primary" onClick={scanCustomer}>
          {t("扫码")}
        </Button>
      </Header>
      {err ? <Note strong>{failText(t, err)}</Note> : null}
      {seen.length ? (
        <Group title={t("最近扫码")}>
          {seen.slice(0, 5).map((s) => (
            <Row key={s.uid} name={labelOf(t, notes, s.uid)} meta={<span>{t("{time} 扫码", { time: fmt.stamp(s.at) })}</span>}>
              <Button variant="ghost" onClick={() => void again(s)}>
                {t("继续")}
              </Button>
            </Row>
          ))}
        </Group>
      ) : null}
      {b?.pending.length ? (
        <Button variant="ghost" className="dk-banner" onClick={() => k.go({ k: "pending" })}>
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
              b.devices.map((l) => (
                <Line key={l.id} l={l} notes={notes} now={p.now()} t={t} ask={(uid, session) => ask({ uid, session, room: false })} />
              ))
            ) : (
              <Note>{t("暂无设备")}</Note>
            )}
          </Group>
          {b.rooms.length ? (
            <Group title={t("睡眠屋")}>
              {b.rooms.map((l) => (
                <Line key={l.id} l={l} room notes={notes} now={p.now()} t={t} ask={(uid, session) => ask({ uid, session, room: true })} />
              ))}
            </Group>
          ) : null}
        </>
      )}
      {dialog}
      <Tabs at="board" pending={b?.pending.length ?? 0} go={k.go} t={t} />
      <ScanOver k={k} scan={scan} close={() => setScan(null)} />
    </>
  );
}

/** 开始检测以后（或从顾客页点「查看」）：短码大字，自动结束时刻，结束检测。 */
export function RunningScreen({ k, session }: { readonly k: Kit; readonly session: Session }): ReactNode {
  const { t, p } = k;
  const room = !session.device;
  const id = (session.device ?? session.room) as string;
  const line = p.useBoard((x) => [...(x.board?.devices ?? []), ...(x.board?.rooms ?? [])].find((l) => l.id === id));
  const boardAt = p.useBoard((x) => x.at);
  const name = p.useNotes((n) => labelOf(t, n, session.uid));
  /* 进来以后看板又刷新过一次，而且这个场次不在了，才算已结束（刚开始时看板还是旧的） */
  const entered = useRef(p.now());
  const live = boardAt <= entered.current || line?.open?.session === session.session;
  const { ask, dialog } = useStop(k, k.home);
  return (
    <>
      <Header title={room ? t("睡眠屋入住") : t("开始检测")} back={k.home} t={t} />
      <div className="dk-center">
        <p className="dk-who">{t("{place} · {name}", { place: line?.name ?? id, name })}</p>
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
export function PendingScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const b = p.useBoard((x) => x.board);
  const notes = p.useNotes((n) => n);
  const name = (id: string): string => b?.devices.find((d) => d.id === id)?.name ?? id;
  /* 扫到顾客的码以后不立刻指定：先弹确认，写明设备、时刻、线索和顾客（备注）。错配比漏配严重（需求 1.4） */
  const [asking, setAsking] = useState<{ readonly id: string; readonly code: string } | null>(null);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  const claim = (id: string): void =>
    setScan({
      title: t("认领结果"),
      hint: t("请扫描要指定的顾客的身份码"),
      async take(code) {
        if (!decodeIdentity(code)) return failText(t, "qr");
        /* 在粘贴框里按回车确认时，同一次按键的后续事件会落到刚出现的确认框的「取消」上，把它关掉（真浏览器里见过）：等这一次按键过去再弹 */
        setTimeout(() => setAsking({ id, code }), 300);
        return true;
      },
    });
  const confirm = async (a: { readonly id: string; readonly code: string }): Promise<void> => {
    const r = await p.claim(a.id, a.code);
    if (!r.ok) {
      if (r.code === "gone") p.refresh();
      return k.fail(r.code, "claim");
    }
    p.refresh();
  };
  const item = asking ? b?.pending.find((x) => x.id === asking.id) : undefined;
  const who = asking ? labelOf(t, notes, decodeIdentity(asking.code)?.uid ?? "") : "";
  const dialog =
    asking && item ? (
      <AlertDialog
        open
        onOpenChange={(open) => !open && setAsking(null)}
        title={t("指定给{name}？", { name: who, $key: true })}
        description={t("{device} · {time}，线索：{hint}", {
          device: name(item.device),
          time: fmt.stamp(item.at),
          hint: item.hint,
          $key: true,
        })}
        cancelLabel={t("取消")}
        actionLabel={t("指定")}
        onAction={() => void confirm(asking)}
      />
    ) : null;
  const switcher = p.renderFactorySlot("city.switcher", {
    title: k.title,
    picture: { app: { icon: "p-asklepios", color: "teal" } },
    named: false,
  });
  return (
    <>
      <Header title={t("待认领")} top switcher={switcher} t={t} />
      {!b ? (
        <Note>{t("正在读取…")}</Note>
      ) : b.pending.length ? (
        <div className="dk-list">
          {b.pending.map((x) => (
            <Row
              key={x.id}
              name={t("{device} · {time}", { device: name(x.device), time: fmt.stamp(x.at) })}
              meta={t("线索：{hint}", { hint: x.hint })}
            >
              <Button variant="primary" onClick={() => claim(x.id)}>
                {t("认领")}
              </Button>
            </Row>
          ))}
        </div>
      ) : null}
      {b && !b.pending.length ? <Note>{t("暂无待认领的结果")}</Note> : null}
      <Note>{t("待认领的结果保留 3 天，只显示设备、时刻和线索，不显示检测值")}</Note>
      {dialog}
      <Tabs at="pending" pending={b?.pending.length ?? 0} go={k.go} t={t} />
      <ScanOver k={k} scan={scan} close={() => setScan(null)} />
    </>
  );
}

/** V0.2's QR code (lib/ui.js qr), drawn from its figure. */
export function Code({ f }: { readonly f: QrFigure }): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: drawn as V0.2 drew it; the figure's caption names the device */}
      <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${f.size} ${f.size}`} shapeRendering="crispEdges">
        <path fill={f.ground} d={f.light} />
        <path stroke={f.ink} d={f.dark} />
      </svg>
    </span>
  );
}

/** 设备码：只列开放自助的设备，网址是城的网址（publicUrl），不写死域名 */
export function CodesScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const b = p.useBoard((x) => x.board);
  const list = b ? selfDevices(b) : [];
  const key = list.map((d) => d.id).join();
  const [codes, setCodes] = useState<Readonly<Record<string, QrFigure | undefined>>>({});
  useEffect(() => {
    let dead = false;
    const ids = key ? key.split(",") : [];
    void Promise.all(ids.map(async (id) => [id, await p.deviceCode(id)] as const)).then((all) => {
      if (!dead) setCodes(Object.fromEntries(all));
    });
    return () => {
      dead = true;
    };
  }, [key, p]);
  const switcher = p.renderFactorySlot("city.switcher", {
    title: k.title,
    picture: { app: { icon: "p-asklepios", color: "teal" } },
    named: false,
  });
  return (
    <>
      <Header title={t("设备码")} top switcher={switcher} t={t} />
      {!b ? (
        <Note>{t("正在读取…")}</Note>
      ) : list.length ? (
        <>
          <div className="dk-codes">
            {list.map((d) => {
              const f = codes[d.id];
              return (
                <figure key={d.id} className="dk-codecard">
                  <figcaption>{t("{name} · 自助", { name: d.name })}</figcaption>
                  <div className="dk-qr">{f ? <Code f={f} /> : null}</div>
                </figure>
              );
            })}
          </div>
          <Note>{t("贴在设备旁，顾客用系统相机扫描后打开自助页")}</Note>
          <Button variant="primary" className="dk-block dk-noprint" onClick={p.print}>
            {t("打印")}
          </Button>
        </>
      ) : (
        <Note>{t("暂无开放自助的设备")}</Note>
      )}
      <Tabs at="codes" pending={b?.pending.length ?? 0} go={k.go} t={t} />
    </>
  );
}
