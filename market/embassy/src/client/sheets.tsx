import { isSeatDid, shortInviteLink } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appKeyMissing, insSignInVia } from "../app-keys.ts";
import type {
  Embassy,
  EmbassyCity,
  EmbassyInvite,
  EmbassyMotion,
  EmbassyProvider,
  EmbassyRecord,
  EmbassySocialAccount,
  SocialGrantRole,
  SocialPlatform,
} from "../model.ts";
import { peopleOf, personOf } from "../people.ts";
import { APPROVE_DAYS, isSteward, linkLive, motionsOf, need, REASON_MAX, votersOf } from "../polis.ts";
import type { ModelSelection } from "./model-settings.ts";
import { RouteSheet } from "./models.tsx";
import { APP_KEYS, acct, CITY_SVC, Face, KEYS, motionTitle, roles, SOCIAL_NAMES, SOCIAL_ORDER, viaLine } from "./parts.tsx";
import { CustomProviderSheet, ProviderKeySheet } from "./providers.tsx";
import { QuotaGrantSheet, QuotaLimitSheet } from "./quota.tsx";
import { freeAccounts } from "./social.tsx";
import type { EmbassyProps, Names, T } from "./types.ts";

export type Open =
  | { readonly kind: "invite" }
  | { readonly kind: "link"; readonly title: string; readonly url: string; readonly key: string; readonly note?: string }
  | { readonly kind: "scan" }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "app"; readonly key: string }
  | { readonly kind: "providerKey"; readonly provider: EmbassyProvider }
  | { readonly kind: "routes"; readonly slot: ModelSelection }
  | { readonly kind: "customProvider"; readonly provider?: EmbassyProvider }
  | { readonly kind: "listing"; readonly on: boolean }
  | { readonly kind: "service"; readonly id: string }
  | { readonly kind: "socialConnect"; readonly platform?: SocialPlatform }
  | { readonly kind: "socialGrant"; readonly account: EmbassySocialAccount }
  | { readonly kind: "socialDisconnect"; readonly account: EmbassySocialAccount }
  | { readonly kind: "socialAccount"; readonly account: EmbassySocialAccount }
  | { readonly kind: "socialEntity"; readonly key?: string }
  | { readonly kind: "logo" }
  | { readonly kind: "pick"; readonly for: "nominate" | "curator" | "inviter" | "rekey"; readonly join?: EmbassyRecord }
  | { readonly kind: "nominate"; readonly who: string }
  | { readonly kind: "remove"; readonly who: string }
  | { readonly kind: "removeResident"; readonly who: string }
  | { readonly kind: "approve"; readonly motion: EmbassyMotion }
  | { readonly kind: "object"; readonly motion: EmbassyMotion }
  | { readonly kind: "grant"; readonly role: "curator" | "inviter"; readonly who: string }
  | { readonly kind: "decline"; readonly join: EmbassyRecord; readonly reasons: readonly string[] }
  | { readonly kind: "rekeyFor"; readonly from: string }
  | { readonly kind: "rekey"; readonly from: string; readonly join: EmbassyRecord }
  | { readonly kind: "quotaLimit"; readonly meter: string }
  | { readonly kind: "quotaGrant"; readonly did: string; readonly only?: string }
  | { readonly kind: "revokeGarden"; readonly did: string; readonly name: string; readonly handle: string };

interface SheetProps {
  readonly props: EmbassyProps;
  readonly c: EmbassyCity;
  readonly cityHandle?: string;
  readonly me: string;
  readonly names: Names;
  readonly t: T;
  readonly open: (sheet: Open) => void;
  readonly close: () => void;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const terms = (t: T, inv: EmbassyInvite): string =>
  inv.used.length
    ? t("Used", { $ctx: "Invite link status: someone has joined the city with it" })
    : inv.revoked
      ? t("Revoked")
      : t("Not used yet", { $ctx: "Invite link status: nobody has joined with it yet" });

export async function openInvite(
  s: Pick<SheetProps, "props" | "c" | "cityHandle" | "t" | "open">,
  busy: { current: boolean },
): Promise<void> {
  if (busy.current) return;
  busy.current = true;
  try {
    const opened = await s.props.invite();
    s.open({
      kind: "link",
      title: s.t("Invite link"),
      url: shortInviteLink(s.props.origin(), opened.code),
      key: opened.key,
    });
  } catch (err) {
    s.props.toast(said(err), true);
  } finally {
    busy.current = false;
  }
}

export async function showInvite(s: Pick<SheetProps, "props" | "c" | "cityHandle" | "t" | "open">, inv: EmbassyInvite): Promise<void> {
  const code = await s.props.codeOf(inv);
  if (!code) return s.props.toast(s.t("This link isn’t saved on this device."), true);
  const url = shortInviteLink(s.props.origin(), code, inv.seat ? { reservedHandle: inv.seat.name } : undefined);
  s.open({ kind: "link", title: s.t("Invite link"), url, key: inv.key });
}

export const roleOf = (t: T, c: EmbassyCity, me: string): string =>
  fmt.list([
    ...(isSteward(c, me) ? [t("Coordinator")] : []),
    ...(c.curators.has(me) ? [t("Curator")] : []),
    ...(c.inviters.has(me) && !isSteward(c, me) ? [t("Inviter")] : []),
  ]) || t("Resident", { $ctx: "My role in this city: a resident with no management duties" });

function Frame({
  t,
  title,
  close,
  busy = false,
  err = "",
  children,
}: {
  readonly t: T;
  readonly title: string;
  readonly close: () => void;
  readonly busy?: boolean;
  readonly err?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={title}
      closeLabel={t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      {children}
    </Sheet>
  );
}

function useYes(close: () => void): {
  readonly busy: boolean;
  readonly err: string;
  readonly say: (err: string) => void;
  readonly yes: (fn: () => Promise<unknown>) => () => Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  const [err, say] = useState("");
  return {
    busy,
    err,
    say,
    yes: (fn) => async () => {
      setBusy(true);
      try {
        await fn();
        close();
      } catch (x) {
        setBusy(false);
        say(said(x));
      }
    },
  };
}

const Cancel = ({ t, close }: { readonly t: T; readonly close: () => void }): ReactNode => (
  <button type="button" className="em-slink" data-close="" onClick={close}>
    {t("Cancel")}
  </button>
);
const Reason = ({
  t,
  required,
  value,
  set,
}: {
  readonly t: T;
  readonly required: boolean;
  readonly value: string;
  readonly set: (v: string) => void;
}): ReactNode => (
  <textarea
    className="em-sheet-in em-reason"
    data-why=""
    rows={3}
    maxLength={REASON_MAX}
    placeholder={required ? t("Reason (required)") : t("Reason (optional)")}
    aria-label={t("Reason")}
    value={value}
    onChange={(e) => set(e.target.value)}
  />
);
const Who = ({ who }: { readonly who: string }): ReactNode => (
  <div className="em-sheet-who">
    <Face id={who} size={44} />
  </div>
);
const SENT = (t: T): string => t("Sent to this city · public");
const GONE = (t: T, name: string): string =>
  t("{name} will no longer be a resident. Their offices end and their handle is released. They can apply to join again.", { name });

export function Facts({
  t,
  names,
  c,
  who,
}: {
  readonly t: T;
  readonly names: Names;
  readonly c: EmbassyCity;
  readonly who: string;
}): ReactNode {
  const p = personOf(c, who, Date.now());
  if (!p) return null;
  return (
    <dl className="em-facts">
      <dt>{t("Joined", { $ctx: "Fact item: when the person joined the city and how many days ago" })}</dt>
      <dd>
        {p.via.kind === "found"
          ? t("Founder", { $ctx: "Lineage: this person founded the city" })
          : p.days
            ? t("{date} · {n} days", { date: fmt.date(p.at), n: p.days })
            : t("Today")}
      </dd>
      {p.via.kind === "found" ? null : (
        <>
          <dt>{t("How they joined")}</dt>
          <dd>{viaLine(t, names, p)}</dd>
        </>
      )}
      <dt>{t("Current roles", { $ctx: "Fact item: the roles this person currently holds" })}</dt>
      <dd>{roles(t, p).length ? fmt.list(roles(t, p)) : t("None", { $ctx: "One fact entry: holds no role" })}</dd>
      <dt>{t("Joined through them")}</dt>
      <dd>{t("{n}", { n: p.brought })}</dd>
    </dl>
  );
}

const tallyLine = (t: T, c: EmbassyCity, n = votersOf(c).length): string => {
  const k = need(n);
  return k <= 1
    ? t("Takes effect when you sign")
    : t("Needs {k} of {n} coordinators to agree · valid for {days} days", { k, n, days: APPROVE_DAYS });
};

function InviteSheet(s: SheetProps): ReactNode {
  const { t, close } = s;
  const busy = useRef(false);
  return (
    <Frame t={t} title={t("Invite")} close={close}>
      <div className="em-pick">
        {isSteward(s.c, s.me) ? (
          <button
            type="button"
            data-k="visa"
            onClick={() => {
              close();
              s.props.go("/who");
            }}
          >
            <b>{t("Reserved Visas")}</b>
            <span>{t("Manage in who")}</span>
          </button>
        ) : null}
        <button
          type="button"
          data-k="link"
          onClick={() => {
            close();
            void openInvite(s, busy);
          }}
        >
          <b>{t("Invite link")}</b>
          <span>{t("Admits one person. Valid until used or revoked.")}</span>
        </button>
      </div>
    </Frame>
  );
}

function LinkSheet(
  s: SheetProps & { readonly title: string; readonly url: string; readonly invite: string; readonly note?: string },
): ReactNode {
  const { t, close, props, names } = s;
  const { toast } = props;
  const inv = s.c.invites.find((i) => i.key === s.invite);
  const usedBy = inv?.used.join("\u0000") ?? "";
  const told = useRef<ReadonlySet<string>>(new Set(inv?.used));
  useEffect(() => {
    for (const who of usedBy ? usedBy.split("\u0000") : []) {
      if (told.current.has(who)) continue;
      told.current = new Set([...told.current, who]);
      toast(t("{name} joined the city", { name: names.of(who) }));
    }
  }, [usedBy, toast, t, names]);
  const copy = async (): Promise<void> => {
    if (await props.copy(s.url)) props.toast(t("Copied"));
    else props.toast(t("Couldn’t copy."), true);
  };
  const share = async (): Promise<void> => {
    await props.share(s.title, s.url);
  };
  return (
    <Frame t={t} title={s.title} close={close}>
      <div className={`em-qr-box${inv && !linkLive(inv) ? " off" : ""}`}>
        <Qr value={s.url} />
      </div>
      <div className="em-sheet-acts center">
        {props.canShare ? (
          <button type="button" className="em-sbtn primary" data-share="" onClick={share}>
            {t("Share")}
          </button>
        ) : null}
        <button type="button" className={`em-sbtn${props.canShare ? "" : " primary"}`} data-copy="" onClick={copy}>
          {t("Copy Link")}
        </button>
      </div>
      <p className="em-sheet-meta center" data-line="">
        {inv ? terms(t, inv) : (s.note ?? t("Not used yet", { $ctx: "Invite link status: nobody has joined with it yet" }))}
      </p>
    </Frame>
  );
}

function ScanSheet(s: SheetProps): ReactNode {
  const { t, close, props } = s;
  const { lens } = props;
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const done = useRef(false);
  const take = (got: string): void => {
    if (done.current) return;
    const r = props.openLink(got.trim());
    if (typeof r === "string") props.go(r);
    if (r !== false) {
      done.current = true;
      close();
    } else setErr(t("This isn’t an application code."));
  };
  const taking = useRef(take);
  taking.current = take;
  const cam = useCallback((box: HTMLDivElement | null) => (box ? lens(box, (hit) => taking.current(hit)) : undefined), [lens]);
  const ok = (): void => {
    if (code.trim()) take(code);
    else setErr(t("Paste it first."));
  };
  return (
    <Frame t={t} title={t("Scan Application Code")} close={close} err={err}>
      <div className="cam" ref={cam} />
      <div className="em-scan-row">
        <input
          className="em-sheet-in"
          id="scanCode"
          placeholder={t("Paste a code")}
          autoComplete="off"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setErr("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") ok();
          }}
        />
        <button type="button" className="em-sbtn primary" data-ok="" onClick={ok}>
          {t("OK")}
        </button>
      </div>
    </Frame>
  );
}

function KeySheet(s: SheetProps & { readonly kind: string; readonly state: Embassy }): ReactNode {
  const { t, close, props } = s;
  const [name] = KEYS(t)[s.kind] ?? [s.kind, ""];
  const cityKey = s.state.keys[s.kind]?.from === "city";
  const [value, setValue] = useState("");
  const { busy, err, say, yes } = useYes(close);
  const go = async (): Promise<void> => {
    const v = value.trim();
    if (!v) return say(t("Paste the key first."));
    if (/^https?:/i.test(v)) return say(t("This doesn’t look like a {name} key.", { name }));
    await yes(() => props.setKey(s.kind, v))();
  };
  return (
    <Frame t={t} title={t("{name} key", { name })} close={close} busy={busy} err={err}>
      <input
        className="em-sheet-in"
        type="password"
        id="emKey"
        placeholder={cityKey ? t("Paste new key") : t("Paste key")}
        autoComplete="off"
        spellCheck={false}
        aria-label={t("{name} key", { name })}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={go}>
          {t("Save", { $ctx: "Button: store the key on the server" })}
        </button>
        {cityKey ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={yes(() => props.setKey(s.kind, ""))}>
            {t("Remove", { $ctx: "Button: remove the key from the server" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">
        {t("The key is sent to {host} and used only for this city’s residents.", { host: props.host(), $key: true })}
      </p>
    </Frame>
  );
}

function AppKeySheet(s: SheetProps & { readonly platform: string; readonly state: Embassy }): ReactNode {
  const { t, close, props } = s;
  const [name, , parts] = APP_KEYS(t)[s.platform] ?? [s.platform, "", []];
  const cityKey = (s.state.apps?.[s.platform] ?? []).some((k) => k.from === "city");
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const { busy, err, say, yes } = useYes(close);
  const go = async (): Promise<void> => {
    const got = parts.map(([key]) => [key, (values[key] ?? "").trim()] as const);
    if (s.platform === "ins") {
      const nonEmpty = got.filter(([, v]) => v !== "");
      if (nonEmpty.length === 0) return say(t("Paste the key first."));
      const map = new Map(got);
      const existing = s.state.apps?.ins ?? [];
      const hadId = existing.some((k) => k.name === "appId" && k.set);
      const hadSecret = existing.some((k) => k.name === "appSecret" && k.set);
      if (
        ((map.get("appId") ?? "") !== "" && (map.get("appSecret") ?? "") === "" && !hadSecret) ||
        ((map.get("appSecret") ?? "") !== "" && (map.get("appId") ?? "") === "" && !hadId)
      ) {
        return say(t("Paste the key first."));
      }
      if (nonEmpty.some(([, v]) => /^https?:/i.test(v))) return say(t("This doesn’t look like a {name} key.", { name }));
      await yes(() => props.setAppKeys(s.platform, Object.fromEntries(nonEmpty)))();
      return;
    }
    if (got.some(([, v]) => !v)) return say(t("Paste the key first."));
    if (got.some(([, v]) => /^https?:/i.test(v))) return say(t("This doesn’t look like a {name} key.", { name }));
    await yes(() => props.setAppKeys(s.platform, Object.fromEntries(got)))();
  };
  return (
    <Frame t={t} title={t("{name} key", { name })} close={close} busy={busy} err={err}>
      {parts.map(([key, label]) => (
        <div key={key} data-part={key}>
          <p className="em-sheet-meta">{label}</p>
          <input
            className="em-sheet-in em-app-in"
            type="password"
            placeholder={cityKey ? t("Paste new key") : t("Paste key")}
            autoComplete="off"
            spellCheck={false}
            aria-label={label}
            value={values[key] ?? ""}
            onChange={(e) => setValues({ ...values, [key]: e.target.value })}
          />
        </div>
      ))}
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={go}>
          {t("Save", { $ctx: "Button: store the key on the server" })}
        </button>
        {cityKey ? (
          <button
            type="button"
            className="em-slink danger"
            data-clear=""
            disabled={busy}
            onClick={yes(() => props.setAppKeys(s.platform, Object.fromEntries(parts.map(([key]) => [key, ""]))))}
          >
            {t("Remove", { $ctx: "Button: remove the key from the server" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">
        {t("The key is sent to {host} and used only for this city’s residents.", { host: props.host(), $key: true })}
      </p>
    </Frame>
  );
}

function ListingSheet(s: SheetProps & { readonly on: boolean }): ReactNode {
  const { t, close, props, on } = s;
  const yes = async (): Promise<void> => {
    close();
    try {
      await props.setOpen(on);
    } catch (err) {
      props.toast(said(err), true);
    }
  };
  return (
    <Frame t={t} title={on ? t("List this city publicly?") : t("Stop listing this city publicly?")} close={close}>
      <p className="em-sheet-say">
        {on
          ? t("This city will be listed on the server’s front page. Search engines can index it, and anyone can visit and apply.", {
              $key: true,
            })
          : t("This city will no longer be listed on the server’s front page, and search engines will stop indexing it.", { $key: true })}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={yes}>
          {on
            ? t("List Publicly", { $ctx: "Button: list this city publicly" })
            : t("Stop Listing", { $ctx: "Button: stop listing this city publicly" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

function ServiceOffSheet(s: SheetProps & { readonly id: string }): ReactNode {
  const { t, close, props, id } = s;
  const row = CITY_SVC(t).find(([k]) => k === id);
  const name = row?.[1] ?? id;
  const yes = async (): Promise<void> => {
    close();
    try {
      await props.setService(id, false);
    } catch (err) {
      props.toast(said(err), true);
    }
  };
  return (
    <Frame
      t={t}
      title={t("Turn off {name}?", { name, $ctx: "Title of the confirmation to turn off a host service; name is the service name" })}
      close={close}
    >
      <p className="em-sheet-say">
        {row?.[3] || t("{name} will stop until it’s turned on again.", { name, $ctx: "Notice before turning off a host service" })}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={yes}>
          {t("Turn Off", { $ctx: "Button: turn off this host service" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

function LogoSheet(s: SheetProps): ReactNode {
  const { t, close, props } = s;
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState("");
  const put = async (src: string): Promise<void> => {
    await props.logo(src);
    close();
  };
  const picked = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      await put(await props.shrink(f));
    } catch (x) {
      setErr(said(x));
    }
  };
  const none = async (): Promise<void> => {
    try {
      await put("");
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Frame t={t} title={t("City logo")} close={close} err={err}>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" data-file="" hidden onChange={picked} />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-pick="" onClick={() => file.current?.click()}>
          {t("Choose Image")}
        </button>
        {s.c.logo ? (
          <button type="button" className="em-slink danger" data-none="" onClick={none}>
            {t("Remove Logo", { $ctx: "Button: remove the city's logo and go back to the default seal" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

function PickSheet(
  s: SheetProps & { readonly for: "nominate" | "curator" | "inviter" | "rekey"; readonly join?: EmbassyRecord | undefined },
): ReactNode {
  const { t, close, c, me, names } = s;
  const title =
    s.for === "nominate"
      ? t("Nominate a Coordinator")
      : s.for === "curator"
        ? t("Appoint a Curator")
        : s.for === "inviter"
          ? t("Appoint an Inviter")
          : t("Choose the Previous Identity", { $ctx: "Change identity: pick the applicant's previous identity from the residents" });
  const then = (who: string): Open =>
    s.for === "nominate"
      ? { kind: "nominate", who }
      : s.for === "rekey" && s.join
        ? { kind: "rekey", from: who, join: s.join }
        : { kind: "grant", role: s.for === "curator" ? "curator" : "inviter", who };
  const [q, setQ] = useState("");
  const people = useMemo(() => {
    const allowed = (who: string): boolean =>
      s.for === "nominate"
        ? !isSteward(c, who)
        : s.for === "curator"
          ? !c.curators.has(who)
          : s.for === "inviter"
            ? !c.inviters.has(who) && !isSteward(c, who)
            : who !== s.join?.by && !isSeatDid(who);
    const all = peopleOf(c, Date.now());
    return [...c.members]
      .filter((who) => who !== me)
      .map((who) => ({ who, name: names.of(who), p: all.get(who) ?? null, ok: allowed(who) }))
      .sort((a, b) => Number(b.ok) - Number(a.ok) || (a.p?.at ?? 0) - (b.p?.at ?? 0));
  }, [c, me, names, s.for, s.join]);
  const meta = (p: (typeof people)[number]["p"]): string =>
    p
      ? [
          p.via.kind === "found"
            ? t("Founder", { $ctx: "Lineage: this person founded the city" })
            : p.days
              ? t("Joined {n} days ago", { n: p.days })
              : t("Joined today"),
          ...roles(t, p),
        ].join(" · ")
      : "";
  const needle = q.trim().toLowerCase();
  const cleanNeedle = needle.replace(/^@/, "");
  const hits = people
    .filter(
      (x) =>
        !needle ||
        x.name.toLowerCase().includes(needle) ||
        x.who.toLowerCase().includes(needle) ||
        (cleanNeedle !== "" && (names.handle?.(x.who)?.toLowerCase().includes(cleanNeedle) ?? false)),
    )
    .slice(0, 300);
  return (
    <Frame t={t} title={title} close={close}>
      <span className="em-sub" data-n="">
        {t("{n}", { n: people.filter((x) => x.ok).length })}
      </span>
      <input
        className="em-sheet-in em-pick-q"
        data-q=""
        type="search"
        placeholder={t("Search names or accounts")}
        autoComplete="off"
        aria-label={t("Search names or accounts")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="em-cities" data-list="">
        {hits.length ? (
          hits.map((x) => (
            <li key={x.who}>
              <button type="button" className="em-cityrow" data-who={x.who} disabled={!x.ok} onClick={() => s.open(then(x.who))}>
                <Face id={x.who} size={32} />
                <span className="em-cityrow-body">
                  <b>{x.name}</b>
                  <span>{meta(x.p)}</span>
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="em-sheet-meta">{t("No results")}</li>
        )}
      </ul>
    </Frame>
  );
}

const WARN = (t: T): string =>
  t("Coordinators can admit residents, appoint and remove people, and change the city’s foundations and API keys.", { $key: true });

function NominateSheet(s: SheetProps & { readonly who: string }): ReactNode {
  const { t, close, c, names, who, props } = s;
  const p = personOf(c, who, Date.now());
  const alone = need(votersOf(c).length) <= 1;
  const { busy, err, yes } = useYes(close);
  return (
    <Frame t={t} title={t("Nominate {name} as coordinator?", { name: names.of(who) })} close={close} busy={busy} err={err}>
      <Who who={who} />
      <Facts t={t} names={names} c={c} who={who} />
      <p className="em-sheet-say em-warn">{WARN(t)}</p>
      <p className="em-sheet-meta">{tallyLine(t, c)}</p>
      {p && !p.inviter ? (
        <button type="button" className="em-alt" data-alt="" onClick={() => s.open({ kind: "grant", role: "inviter", who })}>
          <b>{t("Appoint as Inviter Instead")}</b>
          <span>{t("Can only create invite links · one coordinator decides")}</span>
        </button>
      ) : null}
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.vote(who, true))}>
          {alone
            ? t("Appoint", { $ctx: "Button: confirm appointing this coordinator" })
            : t("Nominate", { $ctx: "Button: propose appointing this coordinator, pending other coordinators' agreement" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

const approve = (props: EmbassyProps, c: EmbassyCity, me: string, id: string): Promise<void> => {
  const m = c.motions.find((x) => x.id === id);
  if (!m || m.votes.has(me)) return Promise.resolve();
  return m.kind === "remove" ? props.remove(m.who) : props.vote(m.who, m.on);
};

function RemoveSheet(s: SheetProps & { readonly who: string }): ReactNode {
  const { t, close, c, names, who, me, props } = s;
  const self = who === me;
  const open = motionsOf(c, Date.now()).find((m) => m.kind === "coord" && m.who === who && !m.on);
  const immediate = self || need(votersOf(c).length) <= 1;
  const { busy, err, yes } = useYes(close);
  const title = self
    ? t("Step down as coordinator?")
    : immediate
      ? t("Have {name} step down?", { name: names.of(who) })
      : t("Propose that {name} step down?", { name: names.of(who) });
  const sign = (): Promise<void> => (self ? props.resign("coordinator") : open ? approve(props, c, me, open.id) : props.vote(who, false));
  return (
    <Frame t={t} title={title} close={close} busy={busy} err={err}>
      <Who who={who} />
      {self ? (
        <p className="em-sheet-say em-warn">{t("After you step down, only another coordinator can appoint you again.", { $key: true })}</p>
      ) : (
        <>
          <Facts t={t} names={names} c={c} who={who} />
          <p className="em-sheet-meta">
            {open ? t("The same proposal is already open. Your signature counts as agreement.") : tallyLine(t, c)}
          </p>
        </>
      )}
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(sign)}>
          {immediate
            ? t("Step Down", { $ctx: "Button: confirm stepping down as coordinator" })
            : open
              ? t("Agree", { $ctx: "Button: cast a vote for this appointment or removal proposal" })
              : t("Propose Stepping Down")}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

function RemoveResidentSheet(s: SheetProps & { readonly who: string }): ReactNode {
  const { t, close, c, names, who, me, props } = s;
  const name = names.of(who);
  const open = motionsOf(c, Date.now()).find((m) => m.kind === "remove" && m.who === who);
  const n = votersOf(c).filter((d) => d !== who).length;
  const immediate = !open && need(n) <= 1;
  const { busy, err, yes } = useYes(close);
  const title = immediate
    ? t("Remove {name} from this city?", { name })
    : open
      ? t("Agree to “{title}”?", { title: motionTitle(t, names, open) })
      : t("Propose removing {name} from this city?", { name });
  const sign = (): Promise<void> => (open ? approve(props, c, me, open.id) : props.remove(who));
  return (
    <Frame t={t} title={title} close={close} busy={busy} err={err}>
      <Who who={who} />
      <Facts t={t} names={names} c={c} who={who} />
      <p className="em-sheet-say em-warn">{GONE(t, name)}</p>
      <p className="em-sheet-meta">
        {open ? t("The same proposal is already open. Your signature counts as agreement.") : tallyLine(t, c, n)}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(sign)}>
          {immediate
            ? t("Remove", { $ctx: "Button: confirm removing this resident from the city" })
            : open
              ? t("Agree", { $ctx: "Button: cast a vote for this appointment or removal proposal" })
              : t("Propose Removal", { $ctx: "Button: open a vote among coordinators to remove this resident from the city" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

function ApproveSheet(s: SheetProps & { readonly motion: EmbassyMotion }): ReactNode {
  const { t, close, c, names, me, props, motion: m } = s;
  const { busy, err, yes } = useYes(close);
  return (
    <Frame t={t} title={t("Agree to “{title}”?", { title: motionTitle(t, names, m) })} close={close} busy={busy} err={err}>
      <p className="em-sheet-meta">{t("Proposed by {who} · {date}", { who: names.of(m.by), date: fmt.date(m.at) })}</p>
      {m.why ? (
        <p className="em-why" dir="auto">
          {m.why}
        </p>
      ) : null}
      <Facts t={t} names={names} c={c} who={m.who} />
      {m.kind === "remove" ? (
        <p className="em-sheet-say em-warn">{GONE(t, names.of(m.who))}</p>
      ) : m.on ? (
        <p className="em-sheet-say em-warn">{WARN(t)}</p>
      ) : null}
      <p className="em-sheet-meta">{t("{have} of {need} votes so far", { have: m.votes.size, need: m.need })}</p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => approve(props, c, me, m.id))}>
          {t("Agree", { $ctx: "Button: cast a vote for this appointment or removal proposal" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

function ObjectSheet(s: SheetProps & { readonly motion: EmbassyMotion }): ReactNode {
  const { t, close, names, props, motion: m } = s;
  const [why, setWhy] = useState("");
  const { busy, err, yes } = useYes(close);
  const sign = async (): Promise<void> => {
    if (!why.trim()) throw new Error(t("Enter a reason first."));
    await props.object(m, why.trim());
  };
  return (
    <Frame t={t} title={t("Object to “{title}”?", { title: motionTitle(t, names, m) })} close={close} busy={busy} err={err}>
      {m.why ? (
        <p className="em-why" dir="auto">
          {m.why}
        </p>
      ) : null}
      <Reason t={t} required value={why} set={setWhy} />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(sign)}>
          {t("Object")}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("Sent to this city · public · not a vote")}</p>
    </Frame>
  );
}

function GrantSheet(s: SheetProps & { readonly role: "curator" | "inviter"; readonly who: string }): ReactNode {
  const { t, close, c, names, props, role, who } = s;
  const { busy, err, yes } = useYes(close);
  return (
    <Frame
      t={t}
      title={
        role === "curator"
          ? t("Appoint {name} as curator?", { name: names.of(who) })
          : t("Appoint {name} as inviter?", { name: names.of(who) })
      }
      close={close}
      busy={busy}
      err={err}
    >
      <Who who={who} />
      <Facts t={t} names={names} c={c} who={who} />
      <p className="em-sheet-meta">
        {role === "curator"
          ? t("Can review this city’s events and manage its calendar and usual places")
          : t("Can create invite links and revoke their own")}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.appoint(who, role, true))}>
          {t("Appoint", { $ctx: "Button: confirm appointing an inviter or curator" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("Sent to this city · public · one coordinator decides")}</p>
    </Frame>
  );
}

function RekeyForSheet(s: SheetProps & { readonly from: string }): ReactNode {
  const { t, close, c, names, from } = s;
  const list = [...c.pending].filter((j) => j.by !== from).sort((a, b) => b.at - a.at);
  return (
    <Frame
      t={t}
      title={t("Choose the New Identity", {
        $ctx: "Change identity, step one: pick a waiting join application whose applicant becomes this person's new identity",
      })}
      close={close}
    >
      <ul className="em-cities" data-list="">
        {list.length ? (
          list.map((j) => (
            <li key={j.id}>
              <button type="button" className="em-cityrow" data-j={j.id} onClick={() => s.open({ kind: "rekey", from, join: j })}>
                <Face id={j.by} size={32} />
                <span className="em-cityrow-body">
                  <b>{names.of(j.by)}</b>
                  <span>{`${t("Applied {date}", { date: fmt.date(j.at) })} · ${j.by.slice(0, 16)}`}</span>
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="em-sheet-meta">{t("No applications to join yet")}</li>
        )}
      </ul>
    </Frame>
  );
}

function RekeySheet(s: SheetProps & { readonly from: string; readonly join: EmbassyRecord }): ReactNode {
  const { t, close, c, names, props, from, join: j } = s;
  const [why, setWhy] = useState("");
  const { busy, err, yes } = useYes(close);
  return (
    <Frame
      t={t}
      title={t("Change {old}’s identity to {new}?", { old: names.of(from), new: names.of(j.by) })}
      close={close}
      busy={busy}
      err={err}
    >
      <Who who={j.by} />
      <Facts t={t} names={names} c={c} who={from} />
      <dl className="em-facts">
        <dt>{t("New identity", { $ctx: "Change identity confirmation page: the identity being switched to" })}</dt>
        <dd>{`${names.of(j.by)} · ${j.by.slice(0, 16)}`}</dd>
        <dt>{t("Applied on")}</dt>
        <dd>{fmt.date(j.at)}</dd>
      </dl>
      <Reason t={t} required={false} value={why} set={setWhy} />
      <p className="em-sheet-say em-warn">
        {t("The previous identity will leave this city. Anything it signs afterward won’t count here.", { $key: true })}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.rekey(from, j, why))}>
          {t("Change", { $ctx: "Button: confirm replacing the old identity with the new one" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

const WHY_MAX = 200;

function DeclineSheet(s: SheetProps & { readonly join: EmbassyRecord; readonly reasons: readonly string[] }): ReactNode {
  const { t, close, names, props, join: j } = s;
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const box = useRef<HTMLTextAreaElement | null>(null);
  const attach = useCallback((node: HTMLTextAreaElement | null) => {
    box.current = node;
    node?.focus();
  }, []);
  const go = async (): Promise<void> => {
    try {
      await props.decline(j, why.trim().slice(0, WHY_MAX));
      close();
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Frame t={t} title={t("Decline {name}’s application", { name: names.of(j.by) })} close={close} err={err}>
      {s.reasons.length ? (
        <div className="em-reasons">
          {s.reasons.map((r) => (
            <button
              key={r}
              type="button"
              data-r=""
              onClick={() => {
                setWhy(r);
                box.current?.focus();
              }}
            >
              {r}
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        ref={attach}
        className="em-sheet-in"
        data-why=""
        rows={3}
        maxLength={WHY_MAX}
        placeholder={t("Reason (optional)")}
        aria-label={t("Reason")}
        value={why}
        onChange={(e) => setWhy(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={go}>
          {t("Decline", { $ctx: "Button: do not let this person in" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("Sent to this city · visible to the applicant", { $key: true })}</p>
    </Frame>
  );
}

const DID_INPUT = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;

function SocialConnectSheet(s: SheetProps & { readonly initialPlatform?: SocialPlatform; readonly state: Embassy }): ReactNode {
  const { t, close, props } = s;
  const [platform, setPlatform] = useState<SocialPlatform>(s.initialPlatform ?? "x");
  const [handle, setHandle] = useState("");
  const [secret, setSecret] = useState("");
  const [extra, setExtra] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const title = SOCIAL_NAMES[platform];
  const oauth = platform === "x" || platform === "ins" || platform === "fb" || platform === "threads";
  const needsAppKey = oauth && appKeyMissing(platform, s.state.apps);
  const viaFacebook = platform === "ins" && insSignInVia(s.state.apps) === "facebook";

  const startDirect = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await props.startSocialAuth(platform);
      if (res.kind === "oauth" && res.url) {
        props.openExternal(res.url);
        return;
      }
      setErr(t("Set {name}’s application credentials first before connecting a city account.", { name: title }));
    } catch (x) {
      setErr(said(x));
    } finally {
      setBusy(false);
    }
  };

  const makeConnectLink = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const opened = await props.createSocialConnectLink(platform);
      s.open({
        kind: "link",
        title: t("One-Time {name} Connect Link", { name: title }),
        url: opened.url,
        key: "",
        note: t("Single use · valid for 30 minutes"),
      });
    } catch (x) {
      setErr(said(x));
    } finally {
      setBusy(false);
    }
  };

  const submitCreds = async (): Promise<void> => {
    if (busy) return;
    if (!secret.trim()) {
      setErr(t("Enter the app password or signer key first."));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await props.connectSocialAccount(platform, {
        ...(handle.trim() ? { handle: handle.trim() } : {}),
        secret: secret.trim(),
        ...(platform === "bsky" && extra.trim() ? { pds: extra.trim() } : {}),
        ...(platform === "farcaster" && extra.trim() ? { fid: extra.trim() } : {}),
        ...(platform === "farcaster" && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      props.toast(t("Connected {name} account.", { name: title }));
      close();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };

  return (
    <Frame t={t} title={t("Connect City Social Account")} close={close} busy={busy} err={err}>
      <div className="em-seg" role="tablist" aria-label={t("Social platform")}>
        {SOCIAL_ORDER.map((pl) => (
          <button
            key={pl}
            type="button"
            role="tab"
            aria-selected={pl === platform}
            data-pl={pl}
            className={pl === platform ? "on" : ""}
            onClick={() => {
              setPlatform(pl);
              setErr("");
            }}
          >
            {SOCIAL_NAMES[pl]}
          </button>
        ))}
      </div>

      {needsAppKey ? (
        <>
          <p className="em-sheet-say">
            {t("Set {name}’s application credentials first before connecting a city account.", { name: title })}
          </p>
          <div className="em-sheet-acts">
            <button type="button" className="em-sbtn primary" data-config-app="" onClick={() => s.open({ kind: "app", key: platform })}>
              {t("Configure Credentials")}
            </button>
            <Cancel t={t} close={close} />
          </div>
        </>
      ) : oauth ? (
        <>
          <p className="em-sheet-say">
            {platform === "x"
              ? t(
                  "X’s API does not support X Delegate sub-accounts. If you can sign in to the primary X account, switch to it in your browser and authorize directly; otherwise, send a one-time connect link to the account holder.",
                )
              : viaFacebook
                ? t(
                    "Instagram connects through Facebook: sign in with the Facebook account that manages the organization’s Page, then choose the Page and its Instagram professional account. Or send a one-time connect link for the account holder to authorize.",
                  )
                : t(
                    "Sign in to the organization’s {name} account directly, or send a one-time connect link for the account holder to authorize.",
                    { name: title },
                  )}
          </p>
          <div className="em-pick em-social-pick">
            <button type="button" data-k="direct" disabled={busy} onClick={() => void startDirect()}>
              <b>{t("Sign In Directly")}</b>
              <span>
                {viaFacebook
                  ? t("Open Facebook in this browser to choose the Page and its Instagram account")
                  : t("Open {name} in this browser to authorize", { name: title })}
              </span>
            </button>
            <button type="button" data-k="handoff" disabled={busy} onClick={() => void makeConnectLink()}>
              <b>{t("One-Time Connect Link")}</b>
              <span>{t("Send to the primary account holder to authorize without sharing passwords")}</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="em-sheet-say">
            {platform === "bsky"
              ? t("Enter the organization’s Bluesky handle and app password, or create a one-time connect link for the account holder.")
              : t(
                  "Enter the organization’s Farcaster username and approved Signer UUID, or create a one-time connect link for the account holder.",
                )}
          </p>
          <a
            className="em-ext-link"
            href={platform === "bsky" ? "https://bsky.app/settings/app-passwords" : "https://dev.neynar.com/"}
            target="_blank"
            rel="noreferrer"
          >
            {platform === "bsky" ? t("Open Bluesky App Passwords ↗") : t("Open Neynar Console for Signer ↗")}
          </a>
          <p className="em-sheet-meta">{t("{name} username", { name: title })}</p>
          <input
            className="em-sheet-in em-app-in"
            data-handle=""
            placeholder={platform === "bsky" ? "zuchiangmai.bsky.social" : "zuchiangmai"}
            autoComplete="off"
            aria-label={t("{name} username", { name: title })}
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
          <p className="em-sheet-meta">{platform === "bsky" ? t("App Password") : t("Approved Signer UUID")}</p>
          <input
            className="em-sheet-in em-app-in"
            type="password"
            data-secret=""
            autoComplete="off"
            aria-label={platform === "bsky" ? t("App Password") : t("Approved Signer UUID")}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          {platform === "bsky" ? (
            <>
              <p className="em-sheet-meta">{t("PDS URL (optional)")}</p>
              <input
                className="em-sheet-in em-app-in"
                placeholder="https://bsky.social"
                autoComplete="off"
                aria-label={t("PDS URL (optional)")}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
            </>
          ) : (
            <>
              <p className="em-sheet-meta">{t("FID (optional)")}</p>
              <input
                className="em-sheet-in em-app-in"
                placeholder="12345"
                autoComplete="off"
                aria-label={t("FID (optional)")}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
              <p className="em-sheet-meta">{t("Neynar API Key (optional)")}</p>
              <input
                className="em-sheet-in em-app-in"
                type="password"
                placeholder="NEYNAR_..."
                autoComplete="off"
                aria-label={t("Neynar API Key (optional)")}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </>
          )}
          <div className="em-sheet-acts">
            <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void submitCreds()}>
              {t("Save Connection")}
            </button>
            <button type="button" className="em-sbtn" data-k="handoff" disabled={busy} onClick={() => void makeConnectLink()}>
              {t("Create Connect Link")}
            </button>
            <Cancel t={t} close={close} />
          </div>
        </>
      )}
    </Frame>
  );
}

function SocialGrantSheet(s: SheetProps & { readonly account: EmbassySocialAccount; readonly state: Embassy }): ReactNode {
  const { t, props, account } = s;
  const existing = (s.state.socialGrants ?? []).find((g) => g.platform === account.platform && g.account === account.id);
  const save = (members: readonly string[], roles: readonly SocialGrantRole[]): Promise<void> =>
    props.setSocialGrant({
      platform: account.platform,
      account: account.id,
      ...(account.handle ? { handle: account.handle } : {}),
      ...(account.name ? { name: account.name } : {}),
      members,
      roles,
    });
  return (
    <GrantForm
      {...s}
      title={t("Permissions for @{handle}", { handle: account.handle || account.name })}
      say={t(
        "Coordinators can publish, schedule, and reply from this account by default. Select roles or residents below to grant shared access in Post.",
      )}
      curator={existing?.roles.includes("curator") ?? false}
      members={existing?.members ?? []}
      clearable={existing !== undefined}
      save={save}
    />
  );
}

function GrantForm(
  s: SheetProps & {
    readonly title: string;
    readonly say: string;
    readonly curator: boolean;
    readonly members: readonly string[];
    readonly clearable: boolean;
    readonly save: (members: readonly string[], roles: readonly SocialGrantRole[]) => Promise<void>;
  },
): ReactNode {
  const { t, close, c, names, save } = s;
  const [curatorOn, setCuratorOn] = useState(s.curator);
  const [members, setMembers] = useState<readonly string[]>([...s.members]);
  const [q, setQ] = useState("");
  const [didInput, setDidInput] = useState("");
  const { busy, err, say, yes } = useYes(close);

  const candidates = useMemo(() => {
    const residents = [...c.members].filter((who) => !isSteward(c, who)).sort((a, b) => names.of(a).localeCompare(names.of(b)));
    const extra = members.filter((did) => !residents.includes(did));
    return [...residents, ...extra];
  }, [c, names, members]);

  const needle = q.trim().toLowerCase();
  const cleanNeedle = needle.replace(/^@/, "");
  const visible = candidates.filter(
    (did) =>
      !needle ||
      names.of(did).toLowerCase().includes(needle) ||
      did.toLowerCase().includes(needle) ||
      (cleanNeedle !== "" && (names.handle?.(did)?.toLowerCase().includes(cleanNeedle) ?? false)),
  );

  const toggleMember = (did: string): void => {
    setMembers((prev) => (prev.includes(did) ? prev.filter((x) => x !== did) : [...prev, did]));
  };

  const addDid = (): void => {
    const raw = didInput.trim();
    if (!raw) return;
    if (!DID_INPUT.test(raw) || raw.length > 256) {
      say(t("Enter a valid DID, e.g. did:zu:..."));
      return;
    }
    if (!members.includes(raw)) setMembers((prev) => [...prev, raw]);
    setDidInput("");
    say("");
  };

  return (
    <Frame t={t} title={s.title} close={close} busy={busy} err={err}>
      <p className="em-sheet-say">{s.say}</p>

      <p className="em-sheet-meta">{t("Grant by role")}</p>
      <label className="em-grant-check" data-role="curator">
        <input type="checkbox" checked={curatorOn} onChange={(e) => setCuratorOn(e.target.checked)} />
        <b>{t("Curator")}</b>
        <small>{t("All curators")}</small>
      </label>

      <p className="em-sheet-meta">{t("Specific residents")}</p>
      {candidates.length > 5 ? (
        <input
          className="em-sheet-in em-pick-q"
          type="search"
          placeholder={t("Search names or accounts")}
          autoComplete="off"
          aria-label={t("Search names or accounts")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      ) : null}
      {visible.length ? (
        <div className="em-grant-list">
          {visible.map((did) => (
            <label key={did} className="em-grant-check" data-member={did}>
              <input type="checkbox" checked={members.includes(did)} onChange={() => toggleMember(did)} />
              <Face id={did} size={26} />
              <b>{names.of(did)}</b>
              {c.curators.has(did) ? <small>{t("Curator")}</small> : <small>{acct(did)}</small>}
            </label>
          ))}
        </div>
      ) : (
        <p className="em-sheet-meta">{t("No results")}</p>
      )}

      <div className="em-scan-row">
        <input
          className="em-sheet-in"
          data-did-in=""
          placeholder="did:zu:..."
          autoComplete="off"
          aria-label={t("Add member by DID")}
          value={didInput}
          onChange={(e) => {
            setDidInput(e.target.value);
            if (err) say("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addDid();
            }
          }}
        />
        <button type="button" className="em-sbtn" data-add-did="" disabled={busy || !didInput.trim()} onClick={addDid}>
          {t("Add")}
        </button>
      </div>

      <div className="em-sheet-acts">
        <button
          type="button"
          className="em-sbtn primary"
          data-yes=""
          disabled={busy}
          onClick={yes(() => save(members, curatorOn ? ["curator"] : []))}
        >
          {t("Save Permissions")}
        </button>
        {s.clearable ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={yes(() => save([], []))}>
            {t("Clear Extra Access")}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

function SocialDisconnectSheet(s: SheetProps & { readonly account: EmbassySocialAccount }): ReactNode {
  const { t, close, props, account } = s;
  const { busy, err, yes } = useYes(close);
  return (
    <Frame t={t} title={t("Disconnect @{handle}?", { handle: account.handle || account.name })} close={close} busy={busy} err={err}>
      <p className="em-sheet-say">
        {t("The host will delete stored credentials for this {name} account, cancel queued posts, and revoke shared member permissions.", {
          name: SOCIAL_NAMES[account.platform],
        })}
      </p>
      <div className="em-sheet-acts">
        <button
          type="button"
          className="em-sbtn primary"
          data-yes=""
          disabled={busy}
          onClick={yes(() => props.disconnectSocialAccount(account.platform, account.id))}
        >
          {t("Disconnect")}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

function SocialAccountSheet(s: SheetProps & { readonly account: EmbassySocialAccount; readonly state: Embassy }): ReactNode {
  const { t, close, open, account } = s;
  const entity = (s.state.socialEntities ?? []).find((e) =>
    e.accounts.some((x) => x.platform === account.platform && x.account === account.id),
  );
  return (
    <Frame t={t} title={`${SOCIAL_NAMES[account.platform]} · @${account.handle || account.name}`} close={close}>
      <p className="em-sheet-say">
        {entity
          ? t("This account belongs to the entity {name}.", { name: entity.name })
          : t("This account is not in an entity yet; you can add it to one.")}
      </p>
      {account.broken ? <p className="em-sheet-say">{t("This account's sign-in has expired. Reconnect it before posting.")}</p> : null}
      <div className="em-sheet-acts">
        {account.broken ? (
          <button
            type="button"
            className="em-sbtn primary"
            data-social-reconnect={`${account.platform}:${account.id}`}
            onClick={() => open({ kind: "socialConnect", platform: account.platform })}
          >
            {t("Reconnect")}
          </button>
        ) : null}
        <button
          type="button"
          className="em-sbtn"
          data-social-grant={`${account.platform}:${account.id}`}
          onClick={() => open({ kind: "socialGrant", account })}
        >
          {t("Permissions")}
        </button>
        <button
          type="button"
          className="em-slink danger"
          data-social-out={`${account.platform}:${account.id}`}
          onClick={() => open({ kind: "socialDisconnect", account })}
        >
          {t("Disconnect")}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

const ENTITY_NAME_MAX = 40;

function SocialEntitySheet(s: SheetProps & { readonly entityKey?: string; readonly state: Embassy }): ReactNode {
  const { t, close, props, entityKey } = s;
  const entities = s.state.socialEntities ?? [];
  const accounts = s.state.socialAccounts ?? [];
  const was = entityKey ? entities.find((e) => e.key === entityKey) : undefined;
  const [name, setName] = useState(was?.name ?? "");
  const [picked, setPicked] = useState<Readonly<Partial<Record<SocialPlatform, string>>>>(() =>
    Object.fromEntries((was?.accounts ?? []).map((a) => [a.platform, a.account])),
  );
  const [removing, setRemoving] = useState(false);
  const { busy, err, yes } = useYes(close);
  const chosen = SOCIAL_ORDER.flatMap((platform) => {
    const account = picked[platform];
    return account ? [{ platform, account }] : [];
  });
  const pick = (platform: SocialPlatform, account: string | undefined): void =>
    setPicked((prev) => {
      const next: Partial<Record<SocialPlatform, string>> = { ...prev };
      if (account) next[platform] = account;
      else delete next[platform];
      return next;
    });
  return (
    <Frame
      t={t}
      title={
        was
          ? t("Edit entity {name}", { name: was.name })
          : t("New entity", { $ctx: "Button: create a new publishing entity, such as a project or brand" })
      }
      close={close}
      busy={busy}
      err={err}
    >
      <p className="em-sheet-say">
        {t(
          "An entity is the name you post under, such as the city itself or a project in it. Entities are peers, and each has one account per platform.",
        )}
      </p>
      <label className="em-sheet-meta" htmlFor="em-entity-name">
        {t("Name", { $ctx: "entity name field" })}
      </label>
      <input
        id="em-entity-name"
        className="em-sheet-in"
        data-entity-name=""
        autoComplete="off"
        maxLength={ENTITY_NAME_MAX}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {SOCIAL_ORDER.map((platform) => {
        const options = freeAccounts(platform, accounts, entities, was?.key);
        const group = `em-entity-${platform}`;
        return (
          <fieldset key={platform} className="em-entity-pick" data-entity-platform={platform}>
            <legend className="em-sheet-meta">{SOCIAL_NAMES[platform]}</legend>
            {options.length === 0 ? (
              <p className="em-quiet">{t("The city has no {name} account yet", { name: SOCIAL_NAMES[platform] })}</p>
            ) : (
              <>
                <label className="em-grant-check">
                  <input type="radio" name={group} checked={!picked[platform]} onChange={() => pick(platform, undefined)} />
                  <b>{t("None", { $ctx: "This entity uses no account on this platform" })}</b>
                </label>
                {options.map(({ account, heldBy }) => (
                  <label key={account.id} className="em-grant-check" data-entity-option={`${platform}:${account.id}`}>
                    <input
                      type="radio"
                      name={group}
                      checked={picked[platform] === account.id}
                      disabled={heldBy !== undefined}
                      onChange={() => pick(platform, account.id)}
                    />
                    <b>{`@${account.handle || account.name}`}</b>
                    {heldBy ? (
                      <small>{t("Already in {name}", { name: heldBy.name })}</small>
                    ) : account.broken ? (
                      <small>{t("Reconnect needed")}</small>
                    ) : null}
                  </label>
                ))}
              </>
            )}
          </fieldset>
        );
      })}
      <div className="em-sheet-acts">
        <button
          type="button"
          className="em-sbtn primary"
          data-yes=""
          disabled={busy || !name.trim()}
          onClick={yes(() => props.saveSocialEntity({ ...(was ? { key: was.key } : {}), name, accounts: chosen }))}
        >
          {was ? t("Save") : t("Create entity")}
        </button>
        {was ? (
          removing ? (
            <button
              type="button"
              className="em-slink danger"
              data-entity-remove=""
              disabled={busy}
              onClick={yes(() => props.removeSocialEntity(was.key))}
            >
              {t("Delete entity")}
            </button>
          ) : (
            <button type="button" className="em-slink danger" data-entity-remove-ask="" disabled={busy} onClick={() => setRemoving(true)}>
              {t("Delete entity…")}
            </button>
          )
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      {removing ? (
        <p className="em-sheet-meta">
          {t("After the entity is deleted, its accounts stay bound to the city, and who can post from them does not change.")}
        </p>
      ) : null}
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

export function Sheets({ sheet, state, ...s }: SheetProps & { readonly sheet: Open | null; readonly state: Embassy }): ReactNode {
  if (!sheet) return null;
  switch (sheet.kind) {
    case "invite":
      return <InviteSheet {...s} />;
    case "link":
      return (
        <LinkSheet
          key={sheet.url}
          {...s}
          title={sheet.title}
          url={sheet.url}
          invite={sheet.key}
          {...(sheet.note !== undefined ? { note: sheet.note } : {})}
        />
      );
    case "scan":
      return <ScanSheet {...s} />;
    case "key":
      return <KeySheet key={sheet.key} {...s} kind={sheet.key} state={state} />;
    case "app":
      return <AppKeySheet key={sheet.key} {...s} platform={sheet.key} state={state} />;
    case "providerKey":
      return <ProviderKeySheet key={sheet.provider.id} t={s.t} props={s.props} provider={sheet.provider} close={s.close} />;
    case "routes":
      return state.config ? (
        <RouteSheet key={sheet.slot} slot={sheet.slot} t={s.t} props={s.props} config={state.config} close={s.close} />
      ) : null;
    case "customProvider":
      return <CustomProviderSheet provider={sheet.provider} t={s.t} props={s.props} close={s.close} />;
    case "listing":
      return <ListingSheet {...s} on={sheet.on} />;
    case "service":
      return <ServiceOffSheet key={sheet.id} {...s} id={sheet.id} />;
    case "socialConnect":
      return (
        <SocialConnectSheet
          key={sheet.platform ?? "default"}
          {...s}
          {...(sheet.platform ? { initialPlatform: sheet.platform } : {})}
          state={state}
        />
      );
    case "socialGrant":
      return <SocialGrantSheet key={`${sheet.account.platform}:${sheet.account.id}`} {...s} account={sheet.account} state={state} />;
    case "socialDisconnect":
      return <SocialDisconnectSheet key={`${sheet.account.platform}:${sheet.account.id}`} {...s} account={sheet.account} />;
    case "socialAccount":
      return <SocialAccountSheet key={`${sheet.account.platform}:${sheet.account.id}`} {...s} account={sheet.account} state={state} />;
    case "socialEntity":
      return <SocialEntitySheet key={sheet.key ?? "new"} {...s} {...(sheet.key ? { entityKey: sheet.key } : {})} state={state} />;
    case "logo":
      return <LogoSheet {...s} />;
    case "pick":
      return <PickSheet key={sheet.for} {...s} for={sheet.for} join={sheet.join} />;
    case "nominate":
      return <NominateSheet key={sheet.who} {...s} who={sheet.who} />;
    case "remove":
      return <RemoveSheet key={sheet.who} {...s} who={sheet.who} />;
    case "removeResident":
      return <RemoveResidentSheet key={sheet.who} {...s} who={sheet.who} />;
    case "approve":
      return <ApproveSheet key={sheet.motion.id} {...s} motion={sheet.motion} />;
    case "object":
      return <ObjectSheet key={sheet.motion.id} {...s} motion={sheet.motion} />;
    case "grant":
      return <GrantSheet key={`${sheet.role}${sheet.who}`} {...s} role={sheet.role} who={sheet.who} />;
    case "decline":
      return <DeclineSheet key={sheet.join.id} {...s} join={sheet.join} reasons={sheet.reasons} />;
    case "rekeyFor":
      return <RekeyForSheet {...s} from={sheet.from} />;
    case "rekey":
      return <RekeySheet key={`${sheet.from}${sheet.join.id}`} {...s} from={sheet.from} join={sheet.join} />;
    case "quotaLimit":
      return <QuotaLimitSheet key={sheet.meter} props={s.props} t={s.t} close={s.close} meter={sheet.meter} />;
    case "quotaGrant":
      return <QuotaGrantSheet key={sheet.did} props={s.props} t={s.t} close={s.close} did={sheet.did} names={s.names} only={sheet.only} />;
    case "revokeGarden":
      return <RevokeGardenSheet key={sheet.did} {...s} target={sheet} />;
  }
}

function RevokeGardenSheet({
  props,
  t,
  close,
  target,
}: SheetProps & { readonly target: { readonly did: string; readonly name: string; readonly handle: string } }): ReactNode {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (): Promise<void> => {
    if (!props.revokeGarden) return;
    setBusy(true);
    setErr("");
    try {
      await props.revokeGarden(target.did, reason);
      props.toast(t("Garden taken down and handle released."));
      close();
    } catch (e) {
      setErr(said(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Frame
      t={t}
      title={t("Take down {name}’s garden?", { name: target.handle ? `@${target.handle}` : target.name })}
      close={close}
      busy={busy}
      err={err}
    >
      <Who who={target.did} />
      <p className="em-sheet-say em-warn">
        {target.handle
          ? t("The public garden page will be removed from the city and @{handle} will be released.", { handle: target.handle })
          : t("The public garden page will be removed from the city.")}
      </p>
      <Reason t={t} required={false} value={reason} set={setReason} />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void submit()}>
          {t("Take Down Garden")}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}
