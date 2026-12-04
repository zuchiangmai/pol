import type { CapabilityId } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { Unsent } from "@pol/ui-kit/unsent";
import { DoorOpen, QrCode } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CapabilityStatus, CheckinMode } from "../model.ts";
import type { T } from "./kit.ts";

interface Words {
  readonly title: string;
  readonly sub: string;
  readonly app: string;
}

const WORDS = (t: T): Readonly<Record<CapabilityId, Words>> => ({
  live: {
    title: t("Live interaction"),
    sub: t("On the day, guests can share ideas and ask questions live."),
    app: t("Live", { $ctx: "App name: interaction during the event itself" }),
  },
});

const ICONS: Readonly<Record<CapabilityId, ReactNode>> = {
  live: <DoorOpen aria-hidden />,
};

interface CapabilityListProps {
  readonly t: T;
  readonly rows: readonly CapabilityStatus[];
  readonly checkin: CheckinMode;
  readonly onCheckin: (mode: CheckinMode) => void;
  readonly onSwitch: (id: CapabilityId, on: boolean) => void;
  readonly onInstall: (id: CapabilityId) => void;
  readonly focus?: CapabilityId | undefined;
  readonly toolbox?: ReactNode;
  readonly unsent?: (id: CapabilityId) => boolean;
}

/**
 * Check-in, then each capability on its own line, then the toolbox the apps put under them. One the device has is a
 * switch; one it has not offers to go and install its app, and is never switched on for the person.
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
          <Button ref={keep(r.id)} className="ev-cap-get" onClick={() => setAsking(r.id)}>
            {t("Set up")}
          </Button>
        )
      }
    />
  );
  const asked = asking ? words[asking] : null;
  return (
    <div className="ev-caps">
      <Checkin t={t} mode={checkin} onChange={onCheckin} />
      {listed.map(line)}
      {toolbox ? <div className="ev-cap-tools">{toolbox}</div> : null}
      <Sheet
        tone="warm"
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
        title={asked ? t("Turn on “{title}”", { title: asked.title }) : ""}
        description={
          asked
            ? t(
                "First install “{app}” from the Workshop. You’ll come back here with everything you filled in, and it’s still up to you whether to turn it on.",
                { app: asked.app },
              )
            : ""
        }
        closeLabel={t("Close")}
        className="ev-sheet ev-jit"
        actions={
          <>
            <Button variant="ghost" onClick={dismiss}>
              {t("Not now")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const id = asking;
                setAsking(null);
                if (id) onInstall(id);
              }}
            >
              {t("Go to the Workshop")}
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
      title={t("Enable check-in")}
      sub={
        mode === "self"
          ? t("Guests scan the venue QR code to check in themselves, with no host confirmation needed.")
          : mode === "host"
            ? t("Guests show a rotating ticket QR code for hosts to scan at the door.")
            : t("Off by default. Turn on when you need attendance tracking or door verification.")
      }
      control={<Switch aria-label={t("Enable check-in")} checked={on} onCheckedChange={(next) => onChange(next ? "self" : "off")} />}
      more={
        on ? (
          <fieldset className="ev-scope-seg" aria-label={t("Check-in method")}>
            {pick("self", t("Self scan"))}
            {pick("host", t("Host scans"))}
          </fieldset>
        ) : null
      }
    />
  );
}
