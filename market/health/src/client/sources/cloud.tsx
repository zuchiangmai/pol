import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Activity, Bike, Circle, HeartPulse, Weight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import type { Link, LinkCode, LinkStatus, LinkSync } from "../lib/health/cloud/link.ts";
import { RowButton, TopBar, useSheetHost, Waiting } from "../parts.tsx";

const t = domain("health");

const PLAIN = { autoComplete: "off", autoCapitalize: "none", autoCorrect: "off", spellCheck: false } as const;

interface Cloud {
  name: string;
  link: Link;
  redirect: string;
  portal: string;
  icon: React.ReactNode;
  open?: boolean;
}

export const cloudFail = (name: string, code: LinkCode, open?: boolean): string => {
  if (open && code === "client")
    return t("{name} didn’t accept the Client ID. Check the ID, and that Confidential is set to No.", { name });
  if (open && code === "forbidden")
    return t("{name} refused access to your data. Check that the app has the user_read and workouts_read permissions.", { name });
  switch (code) {
    case "network":
      return t("Couldn’t connect. Try again later.");
    case "slow":
      return t("Too many requests to {name}. Try again later.", { name });
    case "reauth":
      return t("{name} authorization has expired. Connect again.", { name });
    case "denied":
      return t("{name} authorization was canceled", { name });
    case "state":
      return t("Authorization didn’t finish. Connect again.");
    case "client":
      return t("The Client ID or Client Secret isn’t correct.");
    case "forbidden":
      return t("{name} refused access to your data. Check that your {name} account has an active membership and has accepted its terms.", {
        name,
      });
    case "none":
      return t("{name} isn’t connected", { name });
    default:
      return t("{name} returned an unexpected response. Try again later.", { name });
  }
};

export const cloudAbandoned = (name: string, q: URLSearchParams): { bad: boolean; text: string } | null =>
  q.get("error") === "access_denied"
    ? { bad: true, text: cloudFail(name, "denied") }
    : q.has("code") || q.has("error")
      ? { bad: true, text: cloudFail(name, "state") }
      : null;

const synced = (name: string, r: LinkSync, open?: boolean): { bad: boolean; text: string } | null =>
  !r.ok
    ? { bad: true, text: cloudFail(name, r.code, open) }
    : "skipped" in r
      ? null
      : { bad: false, text: t("Synced {n, number} {n, plural, one {record} other {records}} from {name}", { n: r.written, name }) };

export function CloudRow({
  deps,
  cloud,
  changed,
  stamp,
  dbReady = true,
}: {
  deps: Deps;
  cloud: Cloud;
  changed: () => void;
  stamp?: number | undefined;
  dbReady?: boolean;
}) {
  const { name, link } = cloud;
  const host = useSheetHost();
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const saved = status && "clientId" in status ? status.clientId : undefined;
  useEffect(() => {
    if (saved) setId((now) => now || saved);
  }, [saved]);
  const keepsSecret = !cloud.open && !!saved && id.trim() === saved;
  const ready = !!id.trim() && (cloud.open || keepsSecret || !!secret.trim());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const live = useRef(true);
  const seq = useRef(0);
  const reload = useCallback(() => {
    const n = ++seq.current;
    void link.status().then(
      (s) => live.current && n === seq.current && setStatus(s),
      () => live.current && n === seq.current && setStatus({ state: "none" }),
    );
  }, [link]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again whenever stamp changes
  useEffect(() => reload(), [reload, stamp]);

  const leaving = useRef(false);
  useEffect(
    () =>
      deps.onPageShow(() => {
        leaving.current = false;
      }),
    [deps],
  );
  const connect = async () => {
    if (!ready || leaving.current) return;
    leaving.current = true;
    try {
      deps.leave(await link.begin(id, secret));
      setTimeout(() => {
        leaving.current = false;
      }, 10_000);
    } catch {
      leaving.current = false;
      setMsg({ bad: true, text: cloudFail(name, "server") });
    }
  };
  const sync = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await link.sync({ force: true });
      if (!live.current) return;
      setMsg(synced(name, r, cloud.open));
      if (r.ok && "written" in r && r.written) changed();
    } catch {
      if (live.current) setMsg({ bad: true, text: cloudFail(name, "server") });
    } finally {
      if (live.current) {
        setBusy(false);
        reload();
      }
    }
  };
  const disconnect = async () => {
    try {
      await link.disconnect();
      setMsg(null);
    } catch {
      setMsg({ bad: true, text: t("Couldn’t finish. Try again.") });
    }
    reload();
  };
  const copy = async () =>
    deps.shell.toast((await deps.copy(cloud.redirect).catch(() => false)) ? t("Copied") : t("Couldn’t copy. Copy it manually."));

  const on = status?.state === "connected";
  const value = !status
    ? null
    : on
      ? status.lastSync
        ? t("Synced {at}", { at: fmt.stamp(status.lastSync) })
        : t("Connected")
      : status.state === "reauth"
        ? t("Reconnect needed")
        : t("Not connected");
  return (
    <>
      <RowButton
        icon={cloud.icon}
        label={name}
        value={value}
        tone={on ? "ok" : status?.state === "reauth" ? "warn" : undefined}
        onClick={() => {
          setMsg(null);
          setOpen(true);
        }}
      />
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={name}
        closeLabel={t("Close")}
        {...(msg?.bad ? { error: msg.text } : {})}
        container={host}
        actions={
          !status ? null : on ? (
            <>
              <Button variant="primary" disabled={busy || !dbReady} onClick={() => void sync()}>
                {busy ? t("Syncing…") : t("Sync Now")}
              </Button>
              <Button variant="ghost" disabled={busy || !dbReady} onClick={() => void disconnect()}>
                {t("Disconnect")}
              </Button>
            </>
          ) : (
            <Button variant="primary" disabled={!ready || !dbReady} onClick={() => void connect()}>
              {t("Connect {name}", { name })}
            </Button>
          )
        }
      >
        {on ? (
          <>
            <p className="h-help">{status.lastSync ? t("Last synced {at}", { at: fmt.stamp(status.lastSync) }) : t("Not synced yet")}</p>
            {dbReady ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
          </>
        ) : status ? (
          <>
            {status.state === "reauth" ? <p className="h-warn">{cloudFail(name, "reauth")}</p> : null}
            <p className="h-help">{t("Connect with your own {name} developer app. You only need to set this up once.", { name })}</p>
            {dbReady ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
            <ol className="h-steps">
              <li>
                <span>{t("Create an app in the {name} developer portal.", { name })}</span>
                <a className="h-ext" href={cloud.portal} target="_blank" rel="noopener noreferrer">
                  {t("Open {name} Developer Portal", { name })}
                  <span aria-hidden="true"> ↗</span>
                </a>
              </li>
              <li>
                <span>{t("Set the Redirect URL to this address.")}</span>
                <div className="h-copy">
                  <code>{cloud.redirect}</code>
                  <Button variant="ghost" onClick={() => void copy()}>
                    {t("Copy")}
                  </Button>
                </div>
              </li>
              {cloud.open ? (
                <li>
                  <span>
                    {t(
                      "Set Confidential to No, so the app needs no Client Secret, and turn on the user_read, workouts_read and offline_data permissions. Then enter its Client ID.",
                    )}
                  </span>
                  <Input label="Client ID" value={id} onChange={(e) => setId(e.target.value)} {...PLAIN} />
                </li>
              ) : (
                <li>
                  <span>{t("Enter the app’s Client ID and Client Secret.")}</span>
                  <Input label="Client ID" value={id} onChange={(e) => setId(e.target.value)} {...PLAIN} />
                  <Input
                    label="Client Secret"
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    autoComplete="off"
                  />
                  {keepsSecret ? <p className="h-m">{t("Leave Client Secret empty to use the one saved on this device.")}</p> : null}
                </li>
              )}
            </ol>
          </>
        ) : null}
        {msg && !msg.bad ? (
          <p className="h-ok" role="status">
            {msg.text}
          </p>
        ) : null}
        <p className="h-help">
          {cloud.open
            ? t("Data comes straight from {name} to this device. After you switch devices or restore a backup, connect again.", { name })
            : t("Data passes through this app’s server and isn’t stored. After you switch devices or restore a backup, connect again.", {
                $key: true,
              })}
        </p>
      </Sheet>
    </>
  );
}

export function CloudReturn({
  deps,
  cloud,
  ready,
  done,
  back,
}: {
  deps: Deps;
  cloud: Cloud;
  ready: boolean;
  done: (msg: { bad: boolean; text: string } | null, here: boolean) => void;
  back: () => void;
}) {
  const { name, link, open } = cloud;
  const ran = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  useEffect(() => {
    if (!ready || ran.current) return;
    ran.current = true;
    const q = deps.takeQuery();
    if (!q.has("code") && !q.has("error")) return done(null, here.current);
    void (async () => {
      try {
        const c = await link.complete(q);
        if (!c.ok) return done({ bad: true, text: cloudFail(name, c.code, open) }, here.current);
        done(synced(name, await link.sync({ force: true }), open) ?? { bad: false, text: t("{name} connected", { name }) }, here.current);
      } catch {
        done({ bad: true, text: cloudFail(name, "server") }, here.current);
      }
    })();
  }, [ready, deps, done, link, name, open]);
  const leave = () => {
    if (!ran.current) {
      ran.current = true;
      const msg = cloudAbandoned(name, deps.takeQuery());
      if (msg) done(msg, false);
    }
    back();
  };
  return (
    <div className="h-page">
      <TopBar title={name} back="page" onBack={leave} />
      <Waiting title={t("Connecting to {name}…", { name })} />
    </div>
  );
}

export const whoopCloud = (deps: Deps): Cloud => ({
  name: "WHOOP",
  link: deps.whoop,
  redirect: deps.whoopRedirect,
  portal: "https://developer-dashboard.whoop.com/",
  icon: <Activity />,
});

export const ouraCloud = (deps: Deps): Cloud => ({
  name: "Oura",
  link: deps.oura,
  redirect: deps.ouraRedirect,
  portal: "https://cloud.ouraring.com/oauth/applications",
  icon: <Circle />,
});

export const withingsCloud = (deps: Deps): Cloud => ({
  name: "Withings",
  link: deps.withings,
  redirect: deps.withingsRedirect,
  portal: "https://developer.withings.com/dashboard/",
  icon: <Weight />,
});

export const polarCloud = (deps: Deps): Cloud => ({
  name: "Polar",
  link: deps.polar,
  redirect: deps.polarRedirect,
  portal: "https://admin.polaraccesslink.com/",
  icon: <HeartPulse />,
});

export const wahooCloud = (deps: Deps): Cloud => ({
  name: "Wahoo",
  link: deps.wahoo,
  redirect: deps.wahooRedirect,
  portal: "https://developers.wahooligan.com/applications",
  icon: <Bike />,
  open: true,
});

const CLOUDS: Record<string, (deps: Deps) => Cloud> = {
  whoop: whoopCloud,
  oura: ouraCloud,
  withings: withingsCloud,
  polar: polarCloud,
  wahoo: wahooCloud,
};

export const cloudOf = (deps: Deps, sub: string): Cloud | null => (Object.hasOwn(CLOUDS, sub) ? (CLOUDS[sub]?.(deps) ?? null) : null);
