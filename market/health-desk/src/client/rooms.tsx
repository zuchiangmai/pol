import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import type { Kit } from "./face.ts";
import type { RoomStay } from "./lib/desk.ts";
import { Group, Row } from "./parts.tsx";

type Taken = RoomStay & { readonly from: number };
const isTaken = (r: RoomStay): r is Taken => r.from !== undefined;

export function RoomStays({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const rooms = p.useRooms((r) => r);
  const [asking, setAsking] = useState<Taken | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const release = async (r: Taken): Promise<void> => {
    setBusy(r.id);
    const done = await p.release(r.id, r.from);
    setBusy(null);
    p.refresh();
    if (!done.ok) return k.fail(done.code, "release");
    p.toast(t("{room} is released. The next guest can check in now.", { room: r.name }));
  };
  if (!rooms?.length) return null;
  return (
    <Group title={t("Sleep Room")}>
      {rooms.map((r) => (
        <Row
          key={r.id}
          name={r.name}
          tone={isTaken(r) ? "busy" : "free"}
          meta={<span>{isTaken(r) ? t("Occupied since {time}", { time: fmt.stamp(r.from) }) : t("Available")}</span>}
        >
          {isTaken(r) ? (
            <Button
              variant="ghost"
              aria-label={t("Release {room}", { room: r.name })}
              disabled={busy === r.id}
              onClick={() => setAsking(r)}
            >
              {t("Release")}
            </Button>
          ) : null}
        </Row>
      ))}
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
