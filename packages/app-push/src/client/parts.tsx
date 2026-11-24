// The small parts 出品's screens share: an app's icon, its status, a line
// that says what went wrong, and what an app needs (the city services, what
// it does with records), read from its code (0135) and said in people's words.

import { isPicture, type Listing, type Manifest, type PublishedStatus, type RecordAccess, recordAccess } from "@pol/contract/market";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import type { PushFace, Say } from "./face.ts";

/** An app's icon: a picture stands on its own ground (the page's art); an icon on the listing's color. */
export function AppIcon({ icon, color, size }: { readonly icon: string; readonly color: string; readonly size?: string }): ReactNode {
  const cls = ["ic", size, isPicture(icon) ? `pic ${icon}` : color].filter(Boolean).join(" ");
  return (
    <span className={cls}>
      <Icon name={icon} />
    </span>
  );
}

/** What went wrong, in one line; nothing when nothing did. */
export function Err({ text }: { readonly text: string | undefined }): ReactNode {
  if (!text) return null;
  return (
    <div className="err" role="alert">
      <Icon name="i-alert" />
      {text}
    </div>
  );
}

const STATUS_CLASS: Readonly<Record<PublishedStatus, string>> = { published: "tag on", takenDown: "tag down", withdrawn: "tag off" };

export function Tag({ status, t, words }: { readonly status: PublishedStatus } & Pick<PushFace, "words"> & { readonly t: Say }): ReactNode {
  const text = status === "published" ? t("已发布") : status === "takenDown" ? words.kiln("已在本城下架") : t("已撤下");
  return <span className={STATUS_CLASS[status]}>{text}</span>;
}

/** The caption over a field or a group. */
export const Cap = ({ text }: { readonly text: string }): ReactNode => <span className="cap">{text}</span>;

/** A set of choices, or rows to read, under a caption: no one input for the caption to name. */
export function Group({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="fld">
      <Cap text={label} />
      {children}
    </div>
  );
}

/** V0.2's 无 for an empty fact. */
export const none = (words: PushFace["words"]): string => words.embassy("无", { $ctx: "事实的一项：没有担任任何角色" });

/** A city service as people call it, as the workshop says it (the two share no code). */
export function serviceTitle(svc: string, words: PushFace["words"]): string {
  switch (svc) {
    case "ai":
      return "AI";
    case "stt":
      return words["pol-services"]("语音转写");
    case "art":
      return words["pol-services"]("纪念章绘制");
    case "link":
      return words["pol-services"]("链接预览");
    case "shot":
      return words["pol-services"]("网页截图");
    case "geo":
      return words["pol-services"]("地点");
    case "feed":
      return words["pol-services"]("播客订阅");
    case "sola":
      return "Social Layer";
    default:
      return svc;
  }
}

/** What a new version adds to the last one: services, and record types or ways of using them. */
export function differences(last: Listing, next: Manifest): { services: string[]; records: RecordAccess[] } {
  const services = next.services.filter((svc) => !last.services.includes(svc));
  const before = new Map(recordAccess(last.grants).map((a) => [a.type, a]));
  const records: RecordAccess[] = [];
  for (const a of recordAccess(next.grants)) {
    const was = before.get(a.type);
    const added = { type: a.type, read: a.read && !was?.read, write: a.write && !was?.write, sign: a.sign && !was?.sign };
    if (added.read || added.write || added.sign) records.push(added);
  }
  return { services, records };
}

type Words = Pick<PushFace, "words" | "describe"> & { readonly t: Say; readonly active: readonly string[] };

export function ServiceRows({
  services,
  added = false,
  words,
  t,
  active,
}: Words & { readonly services: readonly string[]; readonly added?: boolean }): ReactNode {
  return services.map((svc) => (
    <div className="r" key={svc}>
      <span className="ico">
        <Icon name="i-spark" />
      </span>
      <span className="what">
        {added ? <>{t("新增服务")} </> : null}
        {serviceTitle(svc, words)}
      </span>
      {active.includes(svc) ? <span className="who ok">{t("本城可用")}</span> : <span className="who bad">{t("本城未加载")}</span>}
    </div>
  ));
}

type Mode = "sign" | "read" | "write";

/**
 * What an app does with records, as V0.2 said it (lib/perm.js, as the workshop says it): one row per sentence,
 * the record types it covers after it, small. Signing as the person comes first, the sensitive kinds marked;
 * reading and writing are of the data on this device. `added`: the rows say what a new version adds.
 */
export function RecordRows({
  access,
  added = false,
  words,
  describe,
  t,
}: Words & { readonly access: readonly RecordAccess[]; readonly added?: boolean }): ReactNode {
  const lines = new Map<string, { mode: Mode; text: string; hot: boolean; types: string[] }>();
  const put = (mode: Mode, type: string): void => {
    const said = describe(type, mode === "read" ? "read" : "write");
    const key = `${mode}\u0000${said.text}`;
    const had = lines.get(key);
    lines.set(key, {
      mode,
      text: said.text,
      hot: (had?.hot ?? false) || (mode === "sign" && said.hot),
      types: [...(had?.types ?? []), type],
    });
  };
  for (const mode of ["sign", "read", "write"] as const) for (const a of access) if (a[mode]) put(mode, a.type);
  const who = (x: { mode: Mode; hot: boolean }): string => {
    if (added) return x.mode === "sign" ? t("新增签名") : x.mode === "write" ? t("新增写入") : t("新增读取");
    return x.mode === "sign" ? (x.hot ? words.kiln("敏感") : words["pol-workshop"]("以你的身份")) : words["pol-workshop"]("本机数据");
  };
  return [...lines.entries()]
    .sort(([, a], [, b]) => Number(b.hot) - Number(a.hot))
    .map(([key, x]) => (
      <div className={x.mode === "sign" ? "r key" : "r"} key={key}>
        <span className="ico">
          <Icon name={x.mode === "sign" ? "i-key" : "a-sheet"} />
        </span>
        <span className="what">
          {x.text} <code>{x.types.join(" ")}</code>
        </span>
        <span className={x.hot ? "who hot" : "who"}>{who(x)}</span>
      </div>
    ));
}

/** Services the city has not loaded: publishing goes ahead (0127), and the page says so. */
export function MissingNote({
  services,
  active,
  t,
}: {
  readonly services: readonly string[];
  readonly active: readonly string[];
  readonly t: Say;
}): ReactNode {
  return services.some((svc) => !active.includes(svc)) ? <Err text={t("可以发布，安装者使用时报错")} /> : null;
}

/** What an app needs, read from its file (0135): the city services, and what it does with records. */
export function Needs({ manifest, ...words }: Words & { readonly manifest: Manifest }): ReactNode {
  const access = recordAccess(manifest.grants);
  return (
    <>
      <Group label={words.words["pol-workshop"]("服务")}>
        {manifest.services.length > 0 ? (
          <div className="rows">
            <ServiceRows services={manifest.services} {...words} />
          </div>
        ) : (
          <p className="none">{none(words.words)}</p>
        )}
        <MissingNote services={manifest.services} active={words.active} t={words.t} />
      </Group>
      <Group label={words.words.kiln("权限")}>
        {access.length > 0 ? (
          <div className="rows">
            <RecordRows access={access} {...words} />
          </div>
        ) : (
          <p className="none">{none(words.words)}</p>
        )}
      </Group>
    </>
  );
}
