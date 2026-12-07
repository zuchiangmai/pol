import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { DatePicker } from "@pol/ui-kit/date-picker";
import { Input } from "@pol/ui-kit/input";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { NOTE_MAX } from "../model.ts";
import type { Kit } from "./face.ts";
import { checkout, DESK_ROOMS, dayKey, openFor, usedDevices } from "./lib/board.ts";
import type { Who } from "./lib/desk.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { labelOf } from "./text.ts";

export function CustomerScreen({ k, qr, who }: { readonly k: Kit; readonly qr: string; readonly who: Who }): ReactNode {
  const { t, p } = k;
  const uid = who.uid;
  const [busy, setBusy] = useState("");
  const note = p.useNotes((n) => n[uid] ?? "");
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
      <Header title={t("Customer")} p={p} back={k.home} t={t} />
      <div className="dk-pad">
        <Input
          label={t("Note (kept only on this device and never sent)")}
          placeholder={labelOf(t, { [uid]: typed }, uid)}
          maxLength={NOTE_MAX}
          value={typed}
          onChange={(e) => {
            setDraft(e.target.value);
            void p.setNote(uid, e.target.value);
          }}
        />
        <Group title={t("Devices Used")}>
          {used.length ? (
            <div className="dk-tags">
              {used.map((u) => (
                <span key={`${u.device}:${u.day}`} className="dk-tag">
                  {t("{name} · {day}", { name: u.name, day: u.at === null ? u.day : fmt.date(u.at, "short") })}
                </span>
              ))}
            </div>
          ) : (
            <Note>{t("No records yet")}</Note>
          )}
        </Group>
        <Group title={t("Choose a device to start testing.")}>
          {!b ? (
            <Note>{t("Loading…")}</Note>
          ) : (
            b.devices.map((d) => {
              const mine = seen("device", d.id);
              return (
                <Row
                  key={d.id}
                  name={d.name}
                  meta={d.open ? (mine ? t("You’re testing") : t("Testing. Can’t select.")) : undefined}
                  tone="busy"
                >
                  {d.open ? (
                    mine ? (
                      <Button variant="ghost" onClick={() => k.go({ k: "running", qr, session: mine })}>
                        {t("View")}
                      </Button>
                    ) : null
                  ) : (
                    <Button variant="primary" disabled={!!busy} onClick={() => void start(d.id)}>
                      {t("Start")}
                    </Button>
                  )}
                </Row>
              );
            })
          )}
          {(DESK_ROOMS ? (b?.rooms ?? []) : []).map((r) => {
            const mine = seen("room", r.id);
            return (
              <Row key={r.id} name={r.name} meta={r.open ? (mine ? t("You’re checked in") : t("Already occupied")) : undefined} tone="busy">
                {r.open ? (
                  mine ? (
                    <Button variant="ghost" onClick={() => k.go({ k: "running", qr, session: mine })}>
                      {t("View")}
                    </Button>
                  ) : null
                ) : (
                  <Button variant="ghost" onClick={() => k.go({ k: "checkin", qr, uid, room: r.id })}>
                    {t("Check In")}
                  </Button>
                )}
              </Row>
            );
          })}
        </Group>
        <div className="dk-actions">
          <Button variant="ghost" onClick={() => k.go({ k: "submit", qr, uid })}>
            {t("Submit Results Manually")}
          </Button>
        </div>
      </div>
    </>
  );
}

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
    if (r.body.until !== until) {
      p.toast(
        t("This room is already checked in, with check-out at {when}. To change it, check out first and then check in again.", {
          when: fmt.stamp(r.body.until),
        }),
        true,
      );
      return k.go({ k: "running", qr, session: r.body });
    }
    k.home();
  };
  return (
    <>
      <Header title={t("Sleep Room Check-In")} p={p} back={() => void k.customer(qr)} t={t} />
      <div className="dk-pad">
        <p className="dk-who">{name}</p>
        <div className="dk-field">
          <span className="dk-label">{t("Room")}</span>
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
          <span className="dk-label">{t("Scheduled check-out time (required)")}</span>
          <div className="dk-when">
            <DatePicker
              aria-label={t("Check-out date")}
              lang={lang()}
              from={dayKey(p.now())}
              value={day}
              onChange={setDay}
              invalid={!!day && !when.ok && when.code === "past"}
            />
            <TimePicker aria-label={t("Check-out time")} lang={lang()} value={hm} onChange={setHm} />
          </div>
          {when.ok || (!day && !hm) ? null : (
            <p className="dk-err">
              {when.code === "past" ? t("Choose a check-out time later than now.") : t("Enter the check-out date and time first.")}
            </p>
          )}
        </div>
        <Note>{t("Room data from check-in to check-out will be encrypted and sent to this customer", { $key: true })}</Note>
        <Note>{t("If no one checks out, the stay ends automatically at check-out time.")}</Note>
        <Button variant="primary" className="dk-block" disabled={!ok || busy} onClick={() => void submit()}>
          {t("Check In", { $ctx: "submit check-in form" })}
        </Button>
      </div>
    </>
  );
}
