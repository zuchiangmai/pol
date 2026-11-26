// 大使馆's sheets, each the parts library's Sheet, opened and closed as the
// page's state (page.tsx `sheet`): choosing how to invite, an invitation's
// link to share, a named visa, the cities the person runs, scanning a code,
// a key for the city's host, putting the city on the public list or taking
// it off, its logo, picking a resident, and the steps about offices (a
// nomination, a dismissal, a vote, an objection, an appointment, a new
// identity, declining a join). Each asks once more before it signs; its words
// and buttons are V0.2's, and an error it meets is written on it.

import { fmt } from "@pol/ui/helpers";
import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Embassy, EmbassyCity, EmbassyInvite, EmbassyMotion, EmbassyRecord } from "../model.ts";
import type { EmbassyProps, Names, T } from "./face.ts";
import { peopleOf, personOf } from "./lib/people.ts";
import { APPROVE_DAYS, FOREVER, isSteward, linkLive, motionsOf, need, REASON_MAX, stewardsOf } from "./lib/polis.ts";
import { APP_KEYS, CITY_SVC, Face, KEYS, roles, viaLine } from "./parts.tsx";

/** A sheet the page has open, and what it is about. */
export type Open =
  | { readonly kind: "invite" }
  | { readonly kind: "link"; readonly title: string; readonly url: string; readonly key: string }
  | { readonly kind: "seat" }
  | { readonly kind: "scan" }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "app"; readonly key: string }
  | { readonly kind: "listing"; readonly on: boolean }
  | { readonly kind: "service"; readonly id: string }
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

/** What every sheet is given: the page's props, the city as now read, who is here, and the way to open another sheet or close this one. */
export interface SheetProps {
  readonly props: EmbassyProps;
  readonly c: EmbassyCity;
  readonly me: string;
  readonly names: Names;
  readonly t: T;
  readonly open: (sheet: Open) => void;
  readonly close: () => void;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The link an invitation travels in: the city, and after # the code 护照 takes (the invitation's CID and its secret); what follows # never reaches a server. */
export const inviteLink = (origin: string, cityId: string, code: string): string => `${origin}/join/${encodeURIComponent(cityId)}#${code}`;

/* pol's invitation admits one person and stays until it is used or withdrawn (specs/city.md): one line of status */
export const terms = (t: T, inv: EmbassyInvite): string =>
  inv.used.length
    ? t("已使用", { $ctx: "邀请链接的状态：有人凭它入城了" })
    : inv.revoked
      ? t("已撤回")
      : t("尚未使用", { $ctx: "邀请链接的状态：还没有人凭它入城" });

/** An invitation opened now, its link shown at once; one at a time. */
export async function openInvite(s: Pick<SheetProps, "props" | "c" | "t" | "open">, busy: { current: boolean }): Promise<void> {
  if (busy.current) return;
  busy.current = true;
  try {
    const opened = await s.props.invite();
    s.open({ kind: "link", title: s.t("邀请链接"), url: inviteLink(s.props.origin(), s.c.id, opened.code), key: opened.key });
  } catch (err) {
    s.props.toast(said(err), true);
  } finally {
    busy.current = false;
  }
}

/** An invitation's link again: only on the device that opened it, where its secret is kept. */
export async function showInvite(s: Pick<SheetProps, "props" | "c" | "t" | "open">, inv: EmbassyInvite): Promise<void> {
  const code = await s.props.codeOf(inv);
  if (!code) return s.props.toast(s.t("链接未保存在本机"), true);
  s.open({ kind: "link", title: s.t("邀请链接"), url: inviteLink(s.props.origin(), s.c.id, code), key: inv.key });
}

/** The person's offices in a city, as the switcher and the city's sheet say them. */
export const roleOf = (t: T, c: EmbassyCity, me: string): string =>
  fmt.list([
    ...(isSteward(c, me) ? [t("协调者")] : []),
    ...(c.curators.has(me) ? [t("策展人")] : []),
    ...(c.inviters.has(me) && !isSteward(c, me) ? [t("邀请人")] : []),
  ]) || t("居民", { $ctx: "我在这座城里的角色：不管事的居民" });

/** A sheet's frame: the parts library's Sheet, its title, its close button, and any error. */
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

/** A sheet's button that signs: grey while it signs, the sheet closes when it is done, an error is written on the sheet. */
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
      <dt>{t("入城", { $ctx: "事实的一项：什么时候入城、到现在几天" })}</dt>
      <dd>
        {p.via.kind === "found"
          ? t("建城", { $ctx: "谱系：这个人建了这座城" })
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
      <dt>{t("现任", { $ctx: "事实的一项：这个人现在担任的角色" })}</dt>
      <dd>{roles(t, p).length ? fmt.list(roles(t, p)) : t("无", { $ctx: "事实的一项：没有担任任何角色" })}</dd>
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

/** Choosing how to invite: a named visa, or a link for one person. */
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

/* pol: the link itself is not written out (it carries the city's DID, the invitation's CID and its secret): its code, and one way to copy it */
function LinkSheet(s: SheetProps & { readonly title: string; readonly url: string; readonly invite: string }): ReactNode {
  const { t, close, props, names } = s;
  const { toast } = props;
  const inv = s.c.invites.find((i) => i.key === s.invite);
  const usedBy = inv?.used.join("\u0000") ?? "";
  const told = useRef<ReadonlySet<string>>(new Set(inv?.used));
  // Someone came in by it while it is open: say who.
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
        {inv ? terms(t, inv) : t("尚未使用", { $ctx: "邀请链接的状态：还没有人凭它入城" })}
      </p>
    </Frame>
  );
}

/** A named visa for one person not here yet, and how long it lasts. */
function SeatSheet(s: SheetProps): ReactNode {
  const { t, close, props } = s;
  const DAYS: readonly (readonly [number, string])[] = [
    [30, t("{n} 天", { n: 30 })],
    [90, t("{n} 天", { n: 90 })],
    [365, t("1 年")],
    [0, t("长期", { $ctx: "待领签证多久有效：一直有效，直到有人领走或者撤回" })],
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
          {t("签发", { $ctx: "按钮：办好这张待领签证" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

/* Scanning: the camera where there is one (V0.2's viewfinder, opened by the plugin's apply), else the code pasted in. pol has no application codes: a link of pol still opens */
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
  // The viewfinder comes with its box, which the sheet draws once it is open, and goes with it.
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

/* pol: the host keeps the key and tries it at once; clearing the city's key falls back to the host's own */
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
          {t("保存", { $ctx: "按钮：把钥匙存到服务器" })}
        </button>
        {cityKey ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={yes(() => props.setKey(s.kind, ""))}>
            {t("移除", { $ctx: "按钮：从服务器拿掉钥匙" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("密钥将提交至 {host}，仅供本城居民使用", { host: props.host(), $key: true })}</p>
    </Frame>
  );
}

/* pol: a social platform's application credentials (zumind 0179), all of them at once; the host keeps them and never
   gives one back. Clearing the city's falls back to the host's own, as with a key */
function AppKeySheet(s: SheetProps & { readonly platform: string; readonly state: Embassy }): ReactNode {
  const { t, close, props } = s;
  const [name, , parts] = APP_KEYS(t)[s.platform] ?? [s.platform, "", []];
  const cityKey = (s.state.apps?.[s.platform] ?? []).some((k) => k.from === "city");
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const { busy, err, say, yes } = useYes(close);
  const go = async (): Promise<void> => {
    const got = parts.map(([key]) => [key, (values[key] ?? "").trim()] as const);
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
          {t("保存", { $ctx: "按钮：把钥匙存到服务器" })}
        </button>
        {cityKey ? (
          <button
            type="button"
            className="em-slink danger"
            data-clear=""
            disabled={busy}
            onClick={yes(() => props.setAppKeys(s.platform, Object.fromEntries(parts.map(([key]) => [key, ""]))))}
          >
            {t("移除", { $ctx: "按钮：从服务器拿掉钥匙" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("密钥将提交至 {host}，仅供本城居民使用", { host: props.host(), $key: true })}</p>
    </Frame>
  );
}

/** On the public list or off it, and with it open to search engines or not (zumind 0173): asked once more, then the city's card says so. */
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
          {on ? t("公开", { $ctx: "按钮：公开这座城" }) : t("取消公开", { $ctx: "按钮：不再公开这座城" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

/** Turning one of the host's services off (zumind 0182): asked once more, saying what stops; then the city signs it. */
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
    <Frame t={t} title={t("停用{name}？", { name, $ctx: "确认停用一项主机服务的标题；name 是服务的名字" })} close={close}>
      <p className="em-sheet-say">{row?.[3] || t("{name}将停止，直到再次启用", { name, $ctx: "停用一项主机服务前的提示" })}</p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" onClick={yes}>
          {t("停用", { $ctx: "按钮：停用这项主机服务" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

/** The city's logo: a picture chosen on this device, made small; or none, and the city's sigil again. */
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
            {t("移除标志", { $ctx: "按钮：拿掉城的标志，换回印纹" })}
          </button>
        ) : null}
        <Cancel t={t} close={close} />
      </div>
    </Frame>
  );
}

/** Picking a resident: the ones the step can be about first, the longest here first; searched by name or account. */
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
          : t("选择原身份", { $ctx: "更换身份：从居民里挑出这份申请的人原来的身份" });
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
          p.via.kind === "found" ? t("建城", { $ctx: "谱系：这个人建了这座城" }) : p.days ? t("入城 {n} 天", { n: p.days }) : t("今天入城"),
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
          {alone ? t("任命", { $ctx: "按钮：确认任命这位协调者" }) : t("提名", { $ctx: "按钮：提议任命这位协调者，等别的协调者同意" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

/** A vote for an open proposal; a vote about the same person and direction joins it (specs/city.md rule 5). */
const approve = (props: EmbassyProps, c: EmbassyCity, me: string, id: string): Promise<void> => {
  const m = c.motions.find((x) => x.id === id);
  if (!m || m.votes.has(me)) return Promise.resolve();
  return props.vote(m.who, m.on);
};

/* Dismissing a coordinator: one's own office ends at once (rule 6); another's is a vote, or joins the open proposal */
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
            ? t("卸任", { $ctx: "按钮：确认卸任协调者" })
            : open
              ? t("同意", { $ctx: "按钮：给这条任免提议投一票" })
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
    : t("{who} 卸任协调者", { who: names.of(m.who), $ctx: "议案的标题：让这位协调者卸任" });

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
          {t("同意", { $ctx: "按钮：给这条任免提议投一票" })}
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
          {t("任命", { $ctx: "按钮：确认任命邀请人或策展人" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("发送至本城 · 公开 · 一位协调者即可")}</p>
    </Frame>
  );
}

/** A resident's new identity, picked among the joins waiting: its signer is the resident under another key. */
function RekeyForSheet(s: SheetProps & { readonly from: string }): ReactNode {
  const { t, close, c, names, from } = s;
  const list = [...c.pending].filter((j) => j.by !== from).sort((a, b) => b.at - a.at);
  return (
    <Frame
      t={t}
      title={t("选择新身份", { $ctx: "更换身份的第一步：从还在等的入城申请里挑一份，它的申请人就是此人的新身份" })}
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
        <dt>{t("新身份", { $ctx: "更换身份的确认页：换过去的那个身份" })}</dt>
        <dd>{`${names.of(j.by)} · ${j.by.slice(0, 16)}`}</dd>
        <dt>{t("申请时间")}</dt>
        <dd>{fmt.date(j.at)}</dd>
      </dl>
      <Reason t={t} required={false} value={why} set={setWhy} />
      <p className="em-sheet-say em-warn">{t("原身份将移出本城，此后签署的内容不再计入", { $key: true })}</p>
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={yes(() => props.rekey(from, j, why))}>
          {t("更换", { $ctx: "按钮：确认把旧身份换成新身份" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{SENT(t)}</p>
    </Frame>
  );
}

/** A reason shown to the person when a join is declined: V0.2's limit */
const WHY_MAX = 200;

function DeclineSheet(s: SheetProps & { readonly join: EmbassyRecord; readonly reasons: readonly string[] }): ReactNode {
  const { t, close, names, props, join: j } = s;
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const box = useRef<HTMLTextAreaElement | null>(null);
  // The reason is where the sheet starts, as it opens (the parts library's sheet keeps the focus it finds inside).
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
          {t("拒绝", { $ctx: "按钮：不让这个人住进来" })}
        </button>
        <Cancel t={t} close={close} />
      </div>
      <p className="em-sheet-meta">{t("发送至本城，申请人可见", { $key: true })}</p>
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
      return <LinkSheet key={sheet.url} {...s} title={sheet.title} url={sheet.url} invite={sheet.key} />;
    case "seat":
      return <SeatSheet {...s} />;
    case "scan":
      return <ScanSheet {...s} />;
    case "key":
      return <KeySheet key={sheet.key} {...s} kind={sheet.key} state={state} />;
    case "app":
      return <AppKeySheet key={sheet.key} {...s} platform={sheet.key} state={state} />;
    case "listing":
      return <ListingSheet {...s} on={sheet.on} />;
    case "service":
      return <ServiceOffSheet key={sheet.id} {...s} id={sheet.id} />;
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
