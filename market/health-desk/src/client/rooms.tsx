import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { Kit } from "./face.ts";
import type { RoomStay } from "./lib/desk.ts";
import { Group, Row } from "./parts.tsx";
import { failText } from "./text.ts";

type Taken = RoomStay & { readonly from: number };
const isTaken = (r: RoomStay): r is Taken => r.from !== undefined;

const HERE = "here";

function MoveSheet({
  k,
  stay,
  rooms,
  close,
}: {
  readonly k: Kit;
  readonly stay: Taken;
  readonly rooms: readonly RoomStay[];
  readonly close: () => void;
}): ReactNode {
  const { t, p } = k;
  const [free] = useState(() => rooms.filter((r) => !isTaken(r) && r.id !== stay.id));
  const prev = stay.prev;
  const only = (prev ? 1 : 0) + free.length === 1;
  const [pick, setPick] = useState(only ? (prev ? HERE : (free[0]?.id ?? "")) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const rescan = pick === HERE && prev ? prev : null;
  const target = rescan ? stay : free.find((r) => r.id === pick);
  const since = rescan ? rescan.from : stay.from;
  const wrong = rescan ? rescan.name : stay.name;
  const landed = async (): Promise<boolean> => {
    const now = await p.roomsNow();
    if (!now.ok || !target) return false;
    const there = now.body.find((r) => r.id === target.id);
    if (rescan) return there?.from === rescan.from;
    const here = now.body.find((r) => r.id === stay.id);
    return there?.from === stay.from && here?.from !== stay.from;
  };
  const move = async (): Promise<void> => {
    if (!target) return;
    setBusy(true);
    setErr("");
    const done = await p.roomMove(
      rescan
        ? { room: stay.id, from: stay.from, prev: { room: rescan.room, from: rescan.from } }
        : { room: stay.id, from: stay.from, to: target.id },
    );
    const ok = done.ok || ((done.code === "gone" || done.code === "network") && (await landed()));
    setBusy(false);
    p.refresh();
    if (ok) {
      close();
      return p.toast(t("The stay is now in {room}.", { room: target.name }));
    }
    if (done.ok) return;
    if (done.code === "busy" || done.code === "auth") return setErr(failText(t, done.code, "move"));
    if (done.code === "gone") close();
    k.fail(done.code, "move");
  };
  const choose = (id: string) => {
    setPick(id);
    setErr("");
  };
  return (
    <Sheet
      open
      onOpenChange={(on) => (on || busy ? undefined : close())}
      title={t("Move the Stay in {room}", { room: stay.name })}
      description={t("Use this when a guest scanned the wrong room’s code. Check which room they are staying in first.")}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" disabled={busy || !target} onClick={() => void move()}>
            {target ? t("Move to {room}", { room: target.name }) : t("Move")}
          </Button>
        </>
      }
    >
      {prev || free.length ? (
        <fieldset className="dk-choice">
          <legend>{t("Room the guest is staying in")}</legend>
          {prev ? (
            <label className="dk-choice-row">
              <input type="radio" name="dk-move-to" value={HERE} checked={pick === HERE} onChange={() => choose(HERE)} />
              <span>
                <span className="dk-choice-label">{stay.name}</span>
                <span className="dk-choice-detail">
                  {t("They scanned {room} first, at {time}.", { room: prev.name, time: fmt.stamp(prev.from) })}
                </span>
              </span>
            </label>
          ) : null}
          {free.map((r) => (
            <label key={r.id} className="dk-choice-row">
              <input type="radio" name="dk-move-to" value={r.id} checked={pick === r.id} onChange={() => choose(r.id)} />
              <span className="dk-choice-label">{r.name}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="dk-note">{t("Every other room has a guest. Moving a stay needs a room nobody has stayed in since it began.")}</p>
      )}
      {target ? (
        <ul className="dk-move-what">
          <li>{t("The stay since {time} is recorded in {to}.", { time: fmt.stamp(since), to: target.name })}</li>
          <li>{t("The readings from {room} are removed from the guest’s app. This can’t be undone.", { room: wrong })}</li>
          {rescan ? null : <li>{t("{room} is available again right away.", { room: stay.name })}</li>}
        </ul>
      ) : null}
    </Sheet>
  );
}

export function RoomStays({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const rooms = p.useRooms((r) => r);
  const [asking, setAsking] = useState<Taken | null>(null);
  const [moving, setMoving] = useState<Taken | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const release = async (r: Taken): Promise<void> => {
    setBusy(r.id);
    const done = await p.release(r.id, r.from);
    setBusy(null);
    p.refresh();
    if (!done.ok) return k.fail(done.code, "release");
    p.toast(t("{room} is released. The next guest can check in now.", { room: r.name }));
  };
  if (!rooms?.length && !moving) return null;
  return (
    <Group title={t("Sleep Room")}>
      {(rooms ?? []).map((r) => (
        <Row
          key={r.id}
          name={r.name}
          tone={isTaken(r) ? "busy" : "free"}
          meta={<span>{isTaken(r) ? t("Occupied since {time}", { time: fmt.stamp(r.from) }) : t("Available")}</span>}
        >
          {isTaken(r) ? (
            <>
              {k.admin ? (
                <Button variant="ghost" aria-label={t("Move the stay in {room}", { room: r.name })} onClick={() => setMoving(r)}>
                  {t("Move")}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                aria-label={t("Release {room}", { room: r.name })}
                disabled={busy === r.id}
                onClick={() => setAsking(r)}
              >
                {t("Release")}
              </Button>
            </>
          ) : null}
        </Row>
      ))}
      {moving ? <MoveSheet k={k} stay={moving} rooms={rooms ?? []} close={() => setMoving(null)} /> : null}
      {asking ? (
        <AlertDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title={t("Release {room}?", { room: asking.name })}
          description={t(
            "Check who is staying in this room first. The account checked in now stops receiving new room data, and anyone with the room code can check in. Data it already received stays with it.",
          )}
          cancelLabel={t("Cancel")}
          actionLabel={t("Release")}
          danger
          onAction={() => void release(asking)}
        />
      ) : null}
    </Group>
  );
}
