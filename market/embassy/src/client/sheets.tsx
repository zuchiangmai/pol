import { fmt } from "@pol/ui/helpers";
import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { CustomProviderSheet, ProviderKeySheet, RouteSheet } from "./config-hub.tsx";
import type { EmbassyProps, Names, T } from "./face.ts";
import { peopleOf, personOf } from "./lib/people.ts";
import { APPROVE_DAYS, FOREVER, isSteward, linkLive, motionsOf, need, REASON_MAX, stewardsOf } from "./lib/polis.ts";
import { APP_KEYS, acct, CITY_SVC, Face, KEYS, roles, SOCIAL_NAMES, SOCIAL_ORDER, viaLine } from "./parts.tsx";
import { freeAccounts } from "./social.tsx";

/** A sheet the page has open, and what it is about. */
export type Open =
  | { readonly kind: "invite" }
  | { readonly kind: "link"; readonly title: string; readonly url: string; readonly key: string; readonly note?: string }
  | { readonly kind: "seat" }
  | { readonly kind: "scan" }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "app"; readonly key: string }
  | { readonly kind: "providerKey"; readonly provider: EmbassyProvider }
  | { readonly kind: "routes" }
  | { readonly kind: "customProvider" }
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
  | { readonly kind: "approve"; readonly motion: EmbassyMotion }
  | { readonly kind: "object"; readonly motion: EmbassyMotion }
  | { readonly kind: "grant"; readonly role: "curator" | "inviter"; readonly who: string }
  | { readonly kind: "decline"; readonly join: EmbassyRecord; readonly reasons: readonly string[] }
  | { readonly kind: "rekeyFor"; readonly from: string }
  | { readonly kind: "rekey"; readonly from: string; readonly join: EmbassyRecord };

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

const inviteLink = (origin: string, cityId: string, code: string, handle?: string): string => {
  const ref = handle !== undefined && handle !== "" && handle.includes(".") ? handle.toLowerCase() : encodeURIComponent(cityId);
  return `${origin}/join/${ref}#${code}`;
};

export const terms = (t: T, inv: EmbassyInvite): string =>
  inv.used.length
    ? t("已使用", { $ctx: "Invite link status: someone has joined the city with it" })
    : inv.revoked
      ? t("已撤回")
      : t("尚未使用", { $ctx: "Invite link status: nobody has joined with it yet" });

/** An invitation opened now, its link shown at once; one at a time. */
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
      title: s.t("邀请链接"),
      url: inviteLink(s.props.origin(), s.c.id, opened.code, s.cityHandle),
      key: opened.key,
    });
  } catch (err) {
    s.props.toast(said(err), true);
  } finally {
    busy.current = false;
  }
}

/** An invitation's link again: only on the device that opened it, where its secret is kept. */
export async function showInvite(s: Pick<SheetProps, "props" | "c" | "cityHandle" | "t" | "open">, inv: EmbassyInvite): Promise<void> {
  const code = await s.props.codeOf(inv);
  if (!code) return s.props.toast(s.t("链接未保存在本机"), true);
  s.open({ kind: "link", title: s.t("邀请链接"), url: inviteLink(s.props.origin(), s.c.id, code, s.cityHandle), key: inv.key });
}

/** The person's offices in a city, as the switcher and the city's sheet say them. */
export const roleOf = (t: T, c: EmbassyCity, me: string): string =>
  fmt.list([
    ...(isSteward(c, me) ? [t("协调者")] : []),
    ...(c.curators.has(me) ? [t("策展人")] : []),
    ...(c.inviters.has(me) && !isSteward(c, me) ? [t("邀请人")] : []),
  ]) || t("居民", { $ctx: "My role in this city: a resident with no management duties" });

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
      closeLabel={t("关闭")}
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
    {t("取消")}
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
    placeholder={required ? t("理由（必填）") : t("理由（选填）")}
    aria-label={t("理由")}
    value={value}
    onChange={(e) => set(e.target.value)}
  />
);
const Who = ({ who }: { readonly who: string }): ReactNode => (
  <div className="em-sheet-who">
    <Face id={who} size={44} />
  </div>
);
const SENT = (t: T): string => t("发送至本城 · 公开");

/** A person's few facts, looked at before a nomination or an appointment: since when, how they came in, their offices, how many came in under them. */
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
  const p = personOf(c, who);
  if (!p) return null;
  return (
    <dl className="em-facts">
      <dt>{t("入城", { $ctx: "Fact item: when the person joined the city and how many days ago" })}</dt>
      <dd>
        {p.via.kind === "found"
          ? t("建城", { $ctx: "Lineage: this person founded the city" })
          : p.days
            ? t("{date} · {n} 天", { date: fmt.date(p.at), n: p.days })
            : t("今天")}
      </dd>
      {p.via.kind === "found" ? null : (
        <>
          <dt>{t("入城方式")}</dt>
          <dd>{viaLine(t, names, p)}</dd>
        </>
      )}
      <dt>{t("现任", { $ctx: "Fact item: the roles this person currently holds" })}</dt>
      <dd>{roles(t, p).length ? fmt.list(roles(t, p)) : t("无", { $ctx: "One fact entry: holds no role" })}</dd>
      <dt>{t("经其入城")}</dt>
      <dd>{t("{n} 位", { n: p.brought })}</dd>
    </dl>
  );
}

const tallyLine = (t: T, c: EmbassyCity): string => {
  const n = stewardsOf(c).length;
  const k = need(n);
  return k <= 1 ? t("签名后立即生效") : t("需 {k} / {n} 位协调者同意 · {days} 天内有效", { k, n, days: APPROVE_DAYS });
};

function InviteSheet(s: SheetProps): ReactNode {
  const { t, close } = s;
  const busy = useRef(false);
  return (
    <Frame t={t} title={t("邀请")} close={close}>
      <div className="em-pick">
        <button type="button" data-k="visa" onClick={() => s.open({ kind: "seat" })}>
          <b>{t("待领签证")}</b>
          <span>{t("为指定的一人签发")}</span>
        </button>
        <button
          type="button"
          data-k="link"
          onClick={() => {
            close();
            void openInvite(s, busy);
          }}
        >
          <b>{t("邀请链接")}</b>
          <span>{t("供一人入城，用过或撤回前有效")}</span>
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
      toast(t("{name} 已入城", { name: names.of(who) }));
    }
  }, [usedBy, toast, t, names]);
  const copy = async (): Promise<void> => {
    if (await props.copy(s.url)) props.toast(t("已复制"));
    else props.toast(t("复制失败"), true);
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
            {t("分享")}
          </button>
        ) : null}
        <button type="button" className={`em-sbtn${props.canShare ? "" : " primary"}`} data-copy="" onClick={copy}>
          {t("复制链接")}
        </button>
      </div>
      <p className="em-sheet-meta center" data-line="">
        {inv ? terms(t, inv) : (s.note ?? t("尚未使用", { $ctx: "Invite link status: nobody has joined with it yet" }))}
      </p>
    </Frame>
  );
}

function SeatSheet(s: SheetProps): ReactNode {
  const { t, close, props } = s;
  const DAYS: readonly (readonly [number, string])[] = [
    [30, t("{n} 天", { n: 30 })],
    [90, t("{n} 天", { n: 90 })],
    [365, t("1 年")],
    [0, t("长期", { $ctx: "How long a pending visa lasts: valid until someone claims it or it is withdrawn" })],
  ];
  const [name, setName] = useState("");
  const [days, setDays] = useState(0);
  const { busy, err, say, yes } = useYes(close);
  const field = useRef<HTMLInputElement>(null);
  const go = async (): Promise<void> => {
    if (!name.trim()) {
      say(t("请先填写受邀人姓名"));
      field.current?.focus();
      return;
    }
    await yes(() => props.seat(name.trim(), days ? Date.now() + days * 864e5 : FOREVER))();
  };
  return (
    <Frame t={t} title={t("签发待领签证")} close={close} busy={busy} err={err}>
      <input
        ref={field}
        className="em-sheet-in"
        data-name=""
        placeholder={t("受邀人姓名")}
        maxLength={40}
        autoComplete="off"
        aria-label={t("受邀人姓名")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void go();
        }}
      />
      <p className="em-sheet-meta">{t("有效期")}</p>
      <div className="em-seg" data-d="">
        {DAYS.map(([d, label]) => (
          <button key={d} type="button" data-v={d} className={d === days ? "on" : ""} onClick={() => setDays(d)}>
            {label}
          </button>
        ))}
      </div>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={go}>
          {t("签发", { $ctx: "Button: complete this pending visa" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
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
    } else setErr(t("不是申请码"));
  };
  const taking = useRef(take);
  taking.current = take;
  const cam = useCallback((box: HTMLDivElement | null) => (box ? lens(box, (hit) => taking.current(hit)) : undefined), [lens]);
  const ok = (): void => {
    if (code.trim()) take(code);
    else setErr(t("请先粘贴"));
  };
  return (
    <Frame t={t} title={t("扫描申请码")} close={close} err={err}>
      <div className="cam" ref={cam} />
      <div className="em-scan-row">
        <input
          className="em-sheet-in"
          id="scanCode"
          placeholder={t("粘贴码")}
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
          {t("确定")}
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
    if (!v) return say(t("请先粘贴密钥"));
    if (/^https?:/i.test(v)) return say(t("密钥格式与 {name} 不符", { name }));
    await yes(() => props.setKey(s.kind, v))();
  };
  return (
    <Frame t={t} title={t("{name} 密钥", { name })} close={close} busy={busy} err={err}>
      <input
        className="em-sheet-in"
        type="password"
        id="emKey"
        placeholder={cityKey ? t("粘贴新密钥") : t("粘贴密钥")}
        autoComplete="off"
        spellCheck={false}
        aria-label={t("{name} 密钥", { name })}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={go}>
          {t("保存", { $ctx: "Button: store the key on the server" })}
        </button>
        {cityKey ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={yes(() => props.setKey(s.kind, ""))}>
            {t("移除", { $ctx: "Button: remove the key from the server" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("密钥将提交至 {host}，仅供本城居民使用", { host: props.host(), $key: true })}</p>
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
      if (nonEmpty.length === 0) return say(t("请先粘贴密钥"));
      const map = new Map(got);
      const existing = s.state.apps?.ins ?? [];
      const hadId = existing.some((k) => k.name === "appId" && k.set);
      const hadSecret = existing.some((k) => k.name === "appSecret" && k.set);
      if (
        ((map.get("appId") ?? "") !== "" && (map.get("appSecret") ?? "") === "" && !hadSecret) ||
        ((map.get("appSecret") ?? "") !== "" && (map.get("appId") ?? "") === "" && !hadId)
      ) {
        return say(t("请先粘贴密钥"));
      }
      if (nonEmpty.some(([, v]) => /^https?:/i.test(v))) return say(t("密钥格式与 {name} 不符", { name }));
      await yes(() => props.setAppKeys(s.platform, Object.fromEntries(nonEmpty)))();
      return;
    }
    if (got.some(([, v]) => !v)) return say(t("请先粘贴密钥"));
    if (got.some(([, v]) => /^https?:/i.test(v))) return say(t("密钥格式与 {name} 不符", { name }));
    await yes(() => props.setAppKeys(s.platform, Object.fromEntries(got)))();
  };
  return (
    <Frame t={t} title={t("{name} 密钥", { name })} close={close} busy={busy} err={err}>
      {parts.map(([key, label]) => (
        <div key={key} data-part={key}>
          <p className="em-sheet-meta">{label}</p>
          <input
            className="em-sheet-in em-app-in"
            type="password"
            placeholder={cityKey ? t("粘贴新密钥") : t("粘贴密钥")}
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
          {t("保存", { $ctx: "Button: store the key on the server" })}
        </button>
        {cityKey ? (
          <button
            type="button"
            className="em-slink danger"
            data-clear=""
            disabled={busy}
            onClick={yes(() => props.setAppKeys(s.platform, Object.fromEntries(parts.map(([key]) => [key, ""]))))}
          >
            {t("移除", { $ctx: "Button: remove the key from the server" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("密钥将提交至 {host}，仅供本城居民使用", { host: props.host(), $key: true })}</p>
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
    <Frame t={t} title={on ? t("公开本城？") : t("取消公开本城？")} close={close}>
      <p className="em-sheet-say">
        {on
          ? t("本城将列在服务器门口，搜索引擎可以收录，任何人都可参观、申请", { $key: true })
          : t("本城将不再列在服务器门口，搜索引擎不再收录", { $key: true })}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={yes}>
          {on ? t("公开", { $ctx: "Button: list this city publicly" }) : t("取消公开", { $ctx: "Button: stop listing this city publicly" })}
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
      title={t("停用{name}？", { name, $ctx: "Title of the confirmation to turn off a host service; name is the service name" })}
      close={close}
    >
      <p className="em-sheet-say">
        {row?.[3] || t("{name}将停止，直到再次启用", { name, $ctx: "Notice before turning off a host service" })}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={yes}>
          {t("停用", { $ctx: "Button: turn off this host service" })}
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
    <Frame t={t} title={t("城的标志")} close={close} err={err}>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" data-file="" hidden onChange={picked} />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-pick="" onClick={() => file.current?.click()}>
          {t("选择图片")}
        </button>
        {s.c.logo ? (
          <button type="button" className="em-slink danger" data-none="" onClick={none}>
            {t("移除标志", { $ctx: "Button: remove the city's logo and go back to the default seal" })}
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
      ? t("提名协调者")
      : s.for === "curator"
        ? t("任命策展人")
        : s.for === "inviter"
          ? t("任命邀请人")
          : t("选择原身份", { $ctx: "Change identity: pick the applicant's previous identity from the residents" });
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
            : who !== s.join?.by;
    const all = peopleOf(c);
    return [...c.members]
      .filter((who) => who !== me)
      .map((who) => ({ who, name: names.of(who), p: all.get(who) ?? null, ok: allowed(who) }))
      .sort((a, b) => Number(b.ok) - Number(a.ok) || (a.p?.at ?? 0) - (b.p?.at ?? 0));
  }, [c, me, names, s.for, s.join]);
  const meta = (p: (typeof people)[number]["p"]): string =>
    p
      ? [
          p.via.kind === "found"
            ? t("建城", { $ctx: "Lineage: this person founded the city" })
            : p.days
              ? t("入城 {n} 天", { n: p.days })
              : t("今天入城"),
          ...roles(t, p),
        ].join(" · ")
      : "";
  const needle = q.trim().toLowerCase();
  const hits = people.filter((x) => !needle || x.name.toLowerCase().includes(needle) || x.who.startsWith(needle)).slice(0, 300);
  return (
    <Frame t={t} title={title} close={close}>
      <span className="em-sub" data-n="">
        {t("{n} 位", { n: people.filter((x) => x.ok).length })}
      </span>
      <input
        className="em-sheet-in em-pick-q"
        data-q=""
        type="search"
        placeholder={t("搜索名字或账号")}
        autoComplete="off"
        aria-label={t("搜索名字或账号")}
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
          <li className="em-sheet-meta">{t("未找到")}</li>
        )}
      </ul>
    </Frame>
  );
}

const WARN = (t: T): string => t("协调者可准入、任免，修改城的根基和 API 密钥", { $key: true });

function NominateSheet(s: SheetProps & { readonly who: string }): ReactNode {
  const { t, close, c, names, who, props } = s;
  const p = personOf(c, who);
  const alone = need(stewardsOf(c).length) <= 1;
  const [why, setWhy] = useState("");
  const { busy, err, yes } = useYes(close);
  return (
    <Frame t={t} title={t("提名 {name} 为协调者？", { name: names.of(who) })} close={close} busy={busy} err={err}>
      <Who who={who} />
      <Facts t={t} names={names} c={c} who={who} />
      <Reason t={t} required={false} value={why} set={setWhy} />
      <p className="em-sheet-say em-warn">{WARN(t)}</p>
      <p className="em-sheet-meta">{tallyLine(t, c)}</p>
      {p && !p.inviter ? (
        <button type="button" className="em-alt" data-alt="" onClick={() => s.open({ kind: "grant", role: "inviter", who })}>
          <b>{t("改为任命邀请人")}</b>
          <span>{t("只能开设邀请链接 · 一位协调者即可")}</span>
        </button>
      ) : null}
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.vote(who, true, why))}>
          {alone
            ? t("任命", { $ctx: "Button: confirm appointing this coordinator" })
            : t("提名", { $ctx: "Button: propose appointing this coordinator, pending other coordinators' agreement" })}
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
  return props.vote(m.who, m.on);
};

function RemoveSheet(s: SheetProps & { readonly who: string }): ReactNode {
  const { t, close, c, names, who, me, props } = s;
  const self = who === me;
  const open = motionsOf(c).find((m) => m.who === who && !m.on);
  const immediate = self || need(stewardsOf(c).length) <= 1;
  const [why, setWhy] = useState("");
  const { busy, err, yes } = useYes(close);
  const title = self
    ? t("卸任协调者？")
    : immediate
      ? t("让 {name} 卸任？", { name: names.of(who) })
      : t("提议 {name} 卸任？", { name: names.of(who) });
  const sign = (): Promise<void> =>
    self ? props.resign("coordinator") : open ? approve(props, c, me, open.id) : props.vote(who, false, why);
  return (
    <Frame t={t} title={title} close={close} busy={busy} err={err}>
      <Who who={who} />
      {self ? (
        <p className="em-sheet-say em-warn">{t("卸任后需其他协调者重新任命", { $key: true })}</p>
      ) : (
        <>
          <Facts t={t} names={names} c={c} who={who} />
          {open ? null : <Reason t={t} required={false} value={why} set={setWhy} />}
          <p className="em-sheet-meta">{open ? t("已有同一提议，签名算作同意") : tallyLine(t, c)}</p>
        </>
      )}
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(sign)}>
          {immediate
            ? t("卸任", { $ctx: "Button: confirm stepping down as coordinator" })
            : open
              ? t("同意", { $ctx: "Button: cast a vote for this appointment or removal proposal" })
              : t("提议卸任")}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

const motionText = (t: T, names: Names, m: EmbassyMotion): string =>
  m.on
    ? t("任命 {who} 为协调者", { who: names.of(m.who) })
    : t("{who} 卸任协调者", { who: names.of(m.who), $ctx: "Motion title: have this coordinator step down" });

function ApproveSheet(s: SheetProps & { readonly motion: EmbassyMotion }): ReactNode {
  const { t, close, c, names, me, props, motion: m } = s;
  const { busy, err, yes } = useYes(close);
  return (
    <Frame t={t} title={t("同意「{title}」？", { title: motionText(t, names, m) })} close={close} busy={busy} err={err}>
      <p className="em-sheet-meta">{t("{who} 提议 · {date}", { who: names.of(m.by), date: fmt.date(m.at) })}</p>
      {m.why ? (
        <p className="em-why" dir="auto">
          {m.why}
        </p>
      ) : null}
      <Facts t={t} names={names} c={c} who={m.who} />
      {m.on ? <p className="em-sheet-say em-warn">{WARN(t)}</p> : null}
      <p className="em-sheet-meta">{t("已有 {have} / {need} 票", { have: m.votes.size, need: m.need })}</p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => approve(props, c, me, m.id))}>
          {t("同意", { $ctx: "Button: cast a vote for this appointment or removal proposal" })}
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
    if (!why.trim()) throw new Error(t("请先填写理由"));
    await props.object(m, why.trim());
  };
  return (
    <Frame t={t} title={t("对「{title}」提出异议？", { title: motionText(t, names, m) })} close={close} busy={busy} err={err}>
      {m.why ? (
        <p className="em-why" dir="auto">
          {m.why}
        </p>
      ) : null}
      <Reason t={t} required value={why} set={setWhy} />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(sign)}>
          {t("提出异议")}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("发送至本城 · 公开 · 不计票")}</p>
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
        role === "curator" ? t("任命 {name} 为策展人？", { name: names.of(who) }) : t("任命 {name} 为邀请人？", { name: names.of(who) })
      }
      close={close}
      busy={busy}
      err={err}
    >
      <Who who={who} />
      <Facts t={t} names={names} c={c} who={who} />
      <p className="em-sheet-meta">
        {role === "curator" ? t("可审核本城活动，管理城的日历和常用地点") : t("可开设邀请链接，撤回自己开的")}
      </p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.appoint(who, role, true))}>
          {t("任命", { $ctx: "Button: confirm appointing an inviter or curator" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("发送至本城 · 公开 · 一位协调者即可")}</p>
    </Frame>
  );
}

function RekeyForSheet(s: SheetProps & { readonly from: string }): ReactNode {
  const { t, close, c, names, from } = s;
  const list = [...c.pending].filter((j) => j.by !== from).sort((a, b) => b.at - a.at);
  return (
    <Frame
      t={t}
      title={t("选择新身份", {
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
                  <span>{`${t("{date} 申请", { date: fmt.date(j.at) })} · ${j.by.slice(0, 16)}`}</span>
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="em-sheet-meta">{t("暂无入城申请")}</li>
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
      title={t("将 {old} 的身份更换为 {new}？", { old: names.of(from), new: names.of(j.by) })}
      close={close}
      busy={busy}
      err={err}
    >
      <Who who={j.by} />
      <Facts t={t} names={names} c={c} who={from} />
      <dl className="em-facts">
        <dt>{t("新身份", { $ctx: "Change identity confirmation page: the identity being switched to" })}</dt>
        <dd>{`${names.of(j.by)} · ${j.by.slice(0, 16)}`}</dd>
        <dt>{t("申请时间")}</dt>
        <dd>{fmt.date(j.at)}</dd>
      </dl>
      <Reason t={t} required={false} value={why} set={setWhy} />
      <p className="em-sheet-say em-warn">{t("原身份将移出本城，此后签署的内容不再计入", { $key: true })}</p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.rekey(from, j, why))}>
          {t("更换", { $ctx: "Button: confirm replacing the old identity with the new one" })}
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
    <Frame t={t} title={t("拒绝 {name} 的申请", { name: names.of(j.by) })} close={close} err={err}>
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
        placeholder={t("理由（选填）")}
        aria-label={t("理由")}
        value={why}
        onChange={(e) => setWhy(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={go}>
          {t("拒绝", { $ctx: "Button: do not let this person in" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("发送至本城，申请人可见", { $key: true })}</p>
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
  const oauth = platform === "x" || platform === "ins" || platform === "fb";
  const appParts = s.state.apps?.[platform];
  const needsAppKey = oauth && appParts !== undefined && (appParts.length === 0 || !appParts.every((k) => k.set));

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
      setErr(t("请先配置 {name} 应用密钥，再绑定城邦账号。", { name: title }));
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
        title: t("{name} 一次性绑定链接", { name: title }),
        url: opened.url,
        key: "",
        note: t("仅限使用一次 · 30 分钟内有效"),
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
      setErr(t("请先填写专用密码或密钥"));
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
      props.toast(t("已绑定 {name} 账号", { name: title }));
      close();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };

  return (
    <Frame t={t} title={t("绑定城邦社交账号")} close={close} busy={busy} err={err}>
      <div className="em-seg" role="tablist" aria-label={t("社交平台")}>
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
          <p className="em-sheet-say">{t("请先配置 {name} 应用密钥，再绑定城邦账号。", { name: title })}</p>
          <div className="em-sheet-acts">
            <button type="button" className="em-sbtn primary" data-config-app="" onClick={() => s.open({ kind: "app", key: platform })}>
              {t("去配置密钥")}
            </button>
            <Cancel t={t} close={close} />
          </div>
        </>
      ) : oauth ? (
        <>
          <p className="em-sheet-say">
            {platform === "x"
              ? t(
                  "X 官方接口不支持委托子号授权。若你能登录目标主号，请先在浏览器切换到该账号后直接授权；若主号在他人手中，可生成一次性绑定链接发给对方。",
                )
              : t("你可以直接登录该组织的 {name} 账号完成绑定，或生成一次性绑定链接发给账号持有人完成授权。", { name: title })}
          </p>
          <div className="em-pick em-social-pick">
            <button type="button" data-k="direct" disabled={busy} onClick={() => void startDirect()}>
              <b>{t("直接登录绑定")}</b>
              <span>{t("在当前浏览器跳转到 {name} 官方页面授权", { name: title })}</span>
            </button>
            <button type="button" data-k="handoff" disabled={busy} onClick={() => void makeConnectLink()}>
              <b>{t("一次性邀请绑定链接")}</b>
              <span>{t("发给持有主号的人打开并授权，无需共享密码")}</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="em-sheet-say">
            {platform === "bsky"
              ? t("填写组织 Bluesky 用户名与应用专用密码，或生成一次性绑定链接发给账号持有人。")
              : t("填写组织 Farcaster 用户名与已授权的 Signer UUID，或生成一次性绑定链接发给账号持有人。")}
          </p>
          <a
            className="em-ext-link"
            href={platform === "bsky" ? "https://bsky.app/settings/app-passwords" : "https://dev.neynar.com/"}
            target="_blank"
            rel="noreferrer"
          >
            {platform === "bsky" ? t("打开 Bluesky 应用专用密码设置 ↗") : t("打开 Neynar 控制台获取 Signer ↗")}
          </a>
          <p className="em-sheet-meta">{t("{name} 用户名", { name: title })}</p>
          <input
            className="em-sheet-in em-app-in"
            data-handle=""
            placeholder={platform === "bsky" ? "zuchiangmai.bsky.social" : "zuchiangmai"}
            autoComplete="off"
            aria-label={t("{name} 用户名", { name: title })}
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
          <p className="em-sheet-meta">{platform === "bsky" ? t("应用专用密码") : t("已授权的 Signer UUID")}</p>
          <input
            className="em-sheet-in em-app-in"
            type="password"
            data-secret=""
            autoComplete="off"
            aria-label={platform === "bsky" ? t("应用专用密码") : t("已授权的 Signer UUID")}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          {platform === "bsky" ? (
            <>
              <p className="em-sheet-meta">{t("PDS 地址（可选）")}</p>
              <input
                className="em-sheet-in em-app-in"
                placeholder="https://bsky.social"
                autoComplete="off"
                aria-label={t("PDS 地址（可选）")}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
            </>
          ) : (
            <>
              <p className="em-sheet-meta">{t("FID（可选）")}</p>
              <input
                className="em-sheet-in em-app-in"
                placeholder="12345"
                autoComplete="off"
                aria-label={t("FID（可选）")}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
              <p className="em-sheet-meta">{t("Neynar API 密钥（可选）")}</p>
              <input
                className="em-sheet-in em-app-in"
                type="password"
                placeholder="NEYNAR_..."
                autoComplete="off"
                aria-label={t("Neynar API 密钥（可选）")}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </>
          )}
          <div className="em-sheet-acts">
            <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void submitCreds()}>
              {t("保存连接")}
            </button>
            <button type="button" className="em-sbtn" data-k="handoff" disabled={busy} onClick={() => void makeConnectLink()}>
              {t("生成绑定链接")}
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
      title={t("分配 @{handle} 发布权限", { handle: account.handle || account.name })}
      say={t("本城协调者默认可使用该账号发帖、排期与回复。勾选下方角色或居民，即可授权他们在「发布」中共同管理。")}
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
  const visible = candidates.filter((did) => !needle || names.of(did).toLowerCase().includes(needle) || did.toLowerCase().includes(needle));

  const toggleMember = (did: string): void => {
    setMembers((prev) => (prev.includes(did) ? prev.filter((x) => x !== did) : [...prev, did]));
  };

  const addDid = (): void => {
    const raw = didInput.trim();
    if (!raw) return;
    if (!DID_INPUT.test(raw) || raw.length > 256) {
      say(t("请输入有效的 DID，例如 did:zu:..."));
      return;
    }
    if (!members.includes(raw)) setMembers((prev) => [...prev, raw]);
    setDidInput("");
    say("");
  };

  return (
    <Frame t={t} title={s.title} close={close} busy={busy} err={err}>
      <p className="em-sheet-say">{s.say}</p>

      <p className="em-sheet-meta">{t("按角色授权")}</p>
      <label className="em-grant-check" data-role="curator">
        <input type="checkbox" checked={curatorOn} onChange={(e) => setCuratorOn(e.target.checked)} />
        <b>{t("策展人")}</b>
        <small>{t("全体策展人可用")}</small>
      </label>

      <p className="em-sheet-meta">{t("指定成员")}</p>
      {candidates.length > 5 ? (
        <input
          className="em-sheet-in em-pick-q"
          type="search"
          placeholder={t("搜索名字或账号")}
          autoComplete="off"
          aria-label={t("搜索名字或账号")}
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
              {c.curators.has(did) ? <small>{t("策展人")}</small> : <small>{acct(did)}</small>}
            </label>
          ))}
        </div>
      ) : (
        <p className="em-sheet-meta">{t("未找到")}</p>
      )}

      <div className="em-scan-row">
        <input
          className="em-sheet-in"
          data-did-in=""
          placeholder="did:zu:..."
          autoComplete="off"
          aria-label={t("手动输入成员 DID")}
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
          {t("添加")}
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
          {t("保存权限")}
        </button>
        {s.clearable ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={yes(() => save([], []))}>
            {t("清空额外授权")}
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
    <Frame t={t} title={t("解绑 @{handle}？", { handle: account.handle || account.name })} close={close} busy={busy} err={err}>
      <p className="em-sheet-say">
        {t("主机将删除该 {name} 账号的访问凭据，等待发出的排期帖将取消，已分配的成员代管权限一并收回。", {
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
          {t("解绑")}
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
        {entity ? t("这个账号属于主体 {name}。", { name: entity.name }) : t("这个账号还没归入主体，可以在主体里绑定它。")}
      </p>
      {account.broken ? <p className="em-sheet-say">{t("这个账号的授权已失效，要重连后才能发布。")}</p> : null}
      <div className="em-sheet-acts">
        {account.broken ? (
          <button
            type="button"
            className="em-sbtn primary"
            data-social-reconnect={`${account.platform}:${account.id}`}
            onClick={() => open({ kind: "socialConnect", platform: account.platform })}
          >
            {t("重连")}
          </button>
        ) : null}
        <button
          type="button"
          className="em-sbtn"
          data-social-grant={`${account.platform}:${account.id}`}
          onClick={() => open({ kind: "socialGrant", account })}
        >
          {t("分配权限")}
        </button>
        <button
          type="button"
          className="em-slink danger"
          data-social-out={`${account.platform}:${account.id}`}
          onClick={() => open({ kind: "socialDisconnect", account })}
        >
          {t("解绑")}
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
          ? t("改主体 {name}", { name: was.name })
          : t("新主体", { $ctx: "Button: create a new publishing entity, such as a project or brand" })
      }
      close={close}
      busy={busy}
      err={err}
    >
      <p className="em-sheet-say">{t("主体是以谁的名义发布，例如城本身，或城里的一个项目。各主体平级，每个主体在每个平台绑一个账号。")}</p>
      <label className="em-sheet-meta" htmlFor="em-entity-name">
        {t("名称")}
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
              <p className="em-quiet">{t("本城还没绑定 {name} 账号", { name: SOCIAL_NAMES[platform] })}</p>
            ) : (
              <>
                <label className="em-grant-check">
                  <input type="radio" name={group} checked={!picked[platform]} onChange={() => pick(platform, undefined)} />
                  <b>{t("不绑定", { $ctx: "This entity uses no account on this platform" })}</b>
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
                      <small>{t("已属于 {name}", { name: heldBy.name })}</small>
                    ) : account.broken ? (
                      <small>{t("需重连")}</small>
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
          {was ? t("保存") : t("建立主体")}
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
              {t("确定删除主体")}
            </button>
          ) : (
            <button type="button" className="em-slink danger" data-entity-remove-ask="" disabled={busy} onClick={() => setRemoving(true)}>
              {t("删除主体")}
            </button>
          )
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      {removing ? <p className="em-sheet-meta">{t("删除主体后，它的账号仍绑在本城，谁能用这些账号发布也不变。")}</p> : null}
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

/** The sheet the page has open, if any. */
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
    case "seat":
      return <SeatSheet {...s} />;
    case "scan":
      return <ScanSheet {...s} />;
    case "key":
      return <KeySheet key={sheet.key} {...s} kind={sheet.key} state={state} />;
    case "app":
      return <AppKeySheet key={sheet.key} {...s} platform={sheet.key} state={state} />;
    case "providerKey":
      return <ProviderKeySheet key={sheet.provider.id} t={s.t} props={s.props} provider={sheet.provider} close={s.close} />;
    case "routes":
      return <RouteSheet t={s.t} props={s.props} state={state} close={s.close} />;
    case "customProvider":
      return <CustomProviderSheet t={s.t} props={s.props} close={s.close} />;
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
  }
}
