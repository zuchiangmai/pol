import { isPicture, type Listing, type Manifest, type PublishedStatus, type RecordAccess, recordAccess } from "@pol/contract/market";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import type { PushFace, Say } from "./draft.ts";

export function AppIcon({ icon, color, size }: { readonly icon: string; readonly color: string; readonly size?: string }): ReactNode {
  const cls = ["ic", size, isPicture(icon) ? `pic ${icon}` : color].filter(Boolean).join(" ");
  return (
    <span className={cls}>
      <Icon name={icon} />
    </span>
  );
}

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
  const text = status === "published" ? t("Published") : status === "takenDown" ? words.kiln("Unpublished in this city") : t("Withdrawn");
  return <span className={STATUS_CLASS[status]}>{text}</span>;
}

export const Cap = ({ text }: { readonly text: string }): ReactNode => <span className="cap">{text}</span>;

export function Group({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="fld">
      <Cap text={label} />
      {children}
    </div>
  );
}

export const none = (words: PushFace["words"]): string => words.embassy("None", { $ctx: "One fact entry: holds no role" });

function serviceTitle(svc: string, words: PushFace["words"]): string {
  switch (svc) {
    case "ai":
      return "AI";
    case "stt":
      return words["pol-services"]("Speech to text");
    case "art":
      return words["pol-services"]("Badge illustration");
    case "link":
      return words["pol-services"]("Link previews");
    case "shot":
      return words["pol-services"]("Web screenshots");
    case "geo":
      return words["pol-services"]("Places");
    case "sola":
      return "Social Layer";
    default:
      return svc;
  }
}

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
        {added ? <>{t("New service ")} </> : null}
        {serviceTitle(svc, words)}
      </span>
      {active.includes(svc) ? (
        <span className="who ok">{t("Available in this city")}</span>
      ) : (
        <span className="who bad">{t("Not loaded in this city")}</span>
      )}
    </div>
  ));
}

type Mode = "sign" | "read" | "write";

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
    if (added) return x.mode === "sign" ? t("New signing ") : x.mode === "write" ? t("New writing ") : t("New reading ");
    return x.mode === "sign"
      ? x.hot
        ? words.kiln("Sensitive")
        : words["pol-workshop"]("As you")
      : words["pol-workshop"]("Data on this device");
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

export function MissingNote({
  services,
  active,
  t,
}: {
  readonly services: readonly string[];
  readonly active: readonly string[];
  readonly t: Say;
}): ReactNode {
  return services.some((svc) => !active.includes(svc)) ? (
    <Err text={t("You can publish it, but it shows an error for people who install it.")} />
  ) : null;
}

export function Needs({ manifest, ...words }: Words & { readonly manifest: Manifest }): ReactNode {
  const access = recordAccess(manifest.grants);
  return (
    <>
      <Group label={words.words["pol-workshop"]("Services")}>
        {manifest.services.length > 0 ? (
          <div className="rows">
            <ServiceRows services={manifest.services} {...words} />
          </div>
        ) : (
          <p className="none">{none(words.words)}</p>
        )}
        <MissingNote services={manifest.services} active={words.active} t={words.t} />
      </Group>
      <Group label={words.words.kiln("Permissions")}>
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
