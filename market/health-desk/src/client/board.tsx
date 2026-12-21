import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DeskSeen } from "../model.ts";
import { BikeRows } from "./bikes.tsx";
import type { Kit, QrFigure, T } from "./face.ts";
import { DESK_ROOMS, fdRow, selfDevices } from "./lib/board.ts";
import type { BoardLine, Session } from "./lib/desk.ts";
import { decodeIdentity } from "./lib/qr.ts";
import { Group, Header, Note, Row, Tabs } from "./parts.tsx";
import { RoomStays } from "./rooms.tsx";
import { Scan, type ScanAsk } from "./scan.tsx";
import { useStop } from "./stop.tsx";
import { failText, labelOf } from "./text.ts";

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
  const down =
    r.state === "unavailable"
      ? l.fd.detail === "no_plate"
        ? t("VALD ForceDecks isn’t connected or is turned off.")
        : t("Unavailable")
      : null;
  return (
    <Row
      name={l.name}
      tone={r.long || (down && r.label) ? "late" : r.state === "available" ? "free" : r.state === "in_use" ? "busy" : "plain"}
      meta={
        r.label ? (
          <>
            {down ? (
              <>
                <span>{down}</span>{" "}
              </>
            ) : null}
            <span>{t("Testing · {name}", { name: r.label })}</span> <span>{t("{n} min so far", { n: fmt.number(mins) })}</span>
            {r.long ? (
              <>
                {" "}
                <span>{t("Over 1 hour. On the device, go back to the Profiles list.")}</span>
              </>
            ) : null}
          </>
        ) : (
          <span>{r.state === "available" ? t("Available") : r.state === "in_use" ? t("In use") : down}</span>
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
              {room
                ? t("Checked in · {name}", { name: labelOf(t, notes, o.uid) })
                : t("Testing · {name}", { name: labelOf(t, notes, o.uid) })}
            </span>{" "}
            <span>{room ? t("Check-out: {time}", { time: fmt.stamp(o.until) }) : t("Until {time}", { time: fmt.time(o.until) })}</span>
          </>
        ) : (
          <>
            <span>{t("Available")}</span> {l.self ? <span>{t("Open Self-Service")}</span> : null}
          </>
        )
      }
    >
      {o ? (
        <Button variant="ghost" onClick={() => ask(o.uid, o.session, !!room)}>
          {room ? t("Check Out") : t("End")}
        </Button>
      ) : null}
    </Row>
  );
}

function ScanOver({ k, scan, close }: { readonly k: Kit; readonly scan: ScanAsk | null; readonly close: () => void }): ReactNode {
  return scan ? <Scan ask={scan} close={close} lens={k.p.lens} now={k.p.now} t={k.t} /> : null;
}

export function BoardScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const b = p.useBoard((x) => x.board);
  const err = p.useBoard((x) => x.err);
  const bikes = p.useBikes((x) => x);
  const shown = (b?.devices ?? []).filter((l) => l.open || !bikes?.some((x) => x.id === l.id));
  const notes = p.useNotes((n) => n);
  const seen = p.useRecent((r) => r);
  const { ask, dialog } = useStop(k);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  const scanCustomer = (): void =>
    setScan({
      title: t("Scan"),
      hint: t("Point the camera at the identity code in the customer’s app."),
      async take(code) {
        if (!decodeIdentity(code)) return failText(t, "qr");
        const r = await p.who(code);
        if (!r.ok) return failText(t, r.code);
        await p.addRecent(code).catch(() => {});
        k.go({ k: "customer", qr: code, who: r.body });
        return true;
      },
    });
  const again = async (s: DeskSeen): Promise<void> => {
    const r = await p.who(s.qr);
    if (r.ok) return k.go({ k: "customer", qr: s.qr, who: r.body });
    if (r.code === "unknown") {
      await p.dropRecent(s.uid).catch(() => {});
      return p.toast(t("This identity code is no longer valid. Ask the customer to show it again, then scan it."), true);
    }
    k.fail(r.code);
  };
  return (
    <>
      <Header title={k.title} p={p} t={t}>
        {k.admin ? (
          <Button variant="ghost" aria-label={t("Authorized Staff")} onClick={() => k.go({ k: "staff" })}>
            {t("Authorize")}
          </Button>
        ) : null}
        <Button variant="primary" onClick={scanCustomer}>
          {t("Scan")}
        </Button>
      </Header>
      {err ? <Note strong>{failText(t, err)}</Note> : null}
      {seen.length ? (
        <Group title={t("Recent Scans")}>
          {seen.slice(0, 5).map((s) => (
            <Row key={s.uid} name={labelOf(t, notes, s.uid)} meta={<span>{t("Scanned {time}", { time: fmt.stamp(s.at) })}</span>}>
              <Button variant="ghost" onClick={() => void again(s)}>
                {t("Continue")}
              </Button>
            </Row>
          ))}
        </Group>
      ) : null}
      {b?.pending.length ? (
        <Button variant="ghost" className="dk-banner" onClick={() => k.go({ k: "pending" })}>
          <span>{t("{n} unclaimed results", { n: fmt.number(b.pending.length) })}</span>
          <span className="dk-num">{b.pending.length}</span>
        </Button>
      ) : null}
      {!b ? (
        <Note>{t("Loading…")}</Note>
      ) : (
        <>
          {shown.length || !bikes?.length ? (
            <>
              <Group title={t("Test Devices")}>
                {shown.length ? (
                  shown.map((l) => (
                    <Line key={l.id} l={l} notes={notes} now={p.now()} t={t} ask={(uid, session) => ask({ uid, session, room: false })} />
                  ))
                ) : (
                  <Note>{t("No devices yet")}</Note>
                )}
              </Group>
            </>
          ) : null}
          <BikeRows k={k} />
          <RoomStays k={k} />
          {DESK_ROOMS && b.rooms.length ? (
            <Group title={t("Sleep Room")}>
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

export function RunningScreen({ k, qr, session }: { readonly k: Kit; readonly qr?: string; readonly session: Session }): ReactNode {
  const { t, p } = k;
  const room = !session.device;
  const id = (session.device ?? session.room) as string;
  const line = p.useBoard((x) => [...(x.board?.devices ?? []), ...(x.board?.rooms ?? [])].find((l) => l.id === id));
  const boardAt = p.useBoard((x) => x.at);
  const name = p.useNotes((n) => labelOf(t, n, session.uid));
  const entered = useRef(p.now());
  const live = boardAt <= entered.current || line?.open?.session === session.session;
  const { ask, dialog } = useStop(k, k.home);
  return (
    <>
      <Header
        title={k.title}
        subTitle={room ? t("Sleep Room Check-In") : t("Start Test")}
        p={p}
        back={() => (qr ? void k.customer(qr) : k.home())}
        t={t}
      />
      <div className="dk-center">
        <p className="dk-who">{t("{place} · {name}", { place: line?.name ?? id, name })}</p>
        {room ? (
          <p className="dk-sub">{t("Check-out time {time}", { time: fmt.stamp(session.until) })}</p>
        ) : (
          <>
            <div className="dk-code" role="img" aria-label={t("Short code")}>
              {session.code}
            </div>
            <p className="dk-sub">{t("Enter this 6-digit number as the patient ID in the device software.")}</p>
            <p className="dk-sub">{t("Ends automatically at {time}", { time: fmt.stamp(session.until) })}</p>
            <div className="dk-card">
              <p className="dk-sub">
                {t(
                  "If the device software has no patient ID field, skip this. Results are matched by test time, so keep the device clock accurate.",
                )}
              </p>
            </div>
          </>
        )}
        {live ? (
          <Button variant="danger" className="dk-block" onClick={() => ask({ uid: session.uid, session: session.session, room })}>
            {room ? t("Check Out") : t("End Test")}
          </Button>
        ) : (
          <Note>{t("Ended")}</Note>
        )}
      </div>
      {dialog}
    </>
  );
}

export function PendingScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const b = p.useBoard((x) => x.board);
  const notes = p.useNotes((n) => n);
  const name = (id: string): string => b?.devices.find((d) => d.id === id)?.name ?? id;
  const [asking, setAsking] = useState<{ readonly id: string; readonly code: string } | null>(null);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  const claim = (id: string): void =>
    setScan({
      title: t("Claim Result"),
      hint: t("Scan the identity code of the customer you’re assigning."),
      async take(code) {
        if (!decodeIdentity(code)) return failText(t, "qr");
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
        title={t("Assign to {name}?", { name: who, $key: true })}
        description={t("{device} · {time}. Hint: {hint}", {
          device: name(item.device),
          time: fmt.stamp(item.at),
          hint: item.hint,
          $key: true,
        })}
        cancelLabel={t("Cancel")}
        actionLabel={t("Assign")}
        onAction={() => void confirm(asking)}
      />
    ) : null;
  return (
    <>
      <Header title={k.title} p={p} t={t} />
      <h2 className="sr-only">{t("Unclaimed")}</h2>
      {!b ? (
        <Note>{t("Loading…")}</Note>
      ) : b.pending.length ? (
        <div className="dk-list">
          {b.pending.map((x) => (
            <Row
              key={x.id}
              name={t("{device} · {time}", { device: name(x.device), time: fmt.stamp(x.at) })}
              meta={t("Hint: {hint}", { hint: x.hint })}
            >
              <Button variant="primary" onClick={() => claim(x.id)}>
                {t("Claim")}
              </Button>
            </Row>
          ))}
        </div>
      ) : null}
      {b && !b.pending.length ? <Note>{t("No unclaimed results")}</Note> : null}
      <Note>{t("Unclaimed results are kept for 3 days. Only the device, time and hint are shown, not the test values.")}</Note>
      {dialog}
      <Tabs at="pending" pending={b?.pending.length ?? 0} go={k.go} t={t} />
      <ScanOver k={k} scan={scan} close={() => setScan(null)} />
    </>
  );
}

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
  return (
    <>
      <Header title={k.title} p={p} t={t} />
      <h2 className="sr-only">{t("Device code")}</h2>
      {!b ? (
        <Note>{t("Loading…")}</Note>
      ) : list.length ? (
        <>
          <div className="dk-codes">
            {list.map((d) => {
              const f = codes[d.id];
              return (
                <figure key={d.id} className="dk-codecard">
                  <figcaption>{t("{name} · Self-service", { name: d.name })}</figcaption>
                  <div className="dk-qr">{f ? <Code f={f} /> : null}</div>
                </figure>
              );
            })}
          </div>
          <Note>{t("Put it next to the device. Customers scan it with their camera app to open the self-service page.")}</Note>
          <Button variant="primary" className="dk-block dk-noprint" onClick={p.print}>
            {t("Print")}
          </Button>
        </>
      ) : (
        <Note>{t("No devices open for self-service")}</Note>
      )}
      <Tabs at="codes" pending={b?.pending.length ?? 0} go={k.go} t={t} />
    </>
  );
}
