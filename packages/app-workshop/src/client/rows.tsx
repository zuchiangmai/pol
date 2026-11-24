// The rows an app's page lists under 服务, and the card that asks to agree to a
// newer version: what the app may sign, read, write and keep, and the city
// services it uses. What signing a record type as the person means is said as
// V0.2 said it (its lib/perm.js, in its domain, so it is translated).
//
// The words of `t`: pol-workshop.

import type { Waiting } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { describe } from "@pol/locale/perm";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import { AppIcon, type Parts, useMissing } from "./parts.tsx";
import { type Say, serviceTitle } from "./words.tsx";

/** The grants the workshop shows (an app's row's intercept): what it signs, its data on this device, the files it keeps, what it opens nearby. */
interface Grants {
  readonly keys?: { readonly types?: readonly string[] };
  readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
  readonly files?: { readonly write?: readonly string[] };
  readonly near?: { readonly topics?: readonly string[] };
}

/** One row: its icon, what it is (a word and a piece of code), and whom or what it concerns. */
export type RowOf = readonly [icon: string, verb: string, what: string, who: string];

function Row({ row: [ico, verb, what, who] }: { readonly row: RowOf }): ReactNode {
  return (
    <div className={ico === "i-key" ? "r key" : "r"}>
      <span className="ico">
        <Icon name={ico === "i-sheet" ? "a-sheet" : ico} />
      </span>
      {/* A space between the word and the code, so that the line reads, and copies, as two words. */}
      <span className="what">
        {verb} <code>{what}</code>
      </span>
      <span className="who">{who}</span>
    </div>
  );
}

/** Rows of the kind above, under one another. */
export function Rows({ rows }: { readonly rows: readonly RowOf[] }): ReactNode {
  return (
    <div className="rows">
      {rows.map((row) => (
        <Row key={row.join(" ")} row={row} />
      ))}
    </div>
  );
}

/**
 * What signing these record types as the person means: one line per sentence, the types it covers after it, the
 * sensitive ones first and marked.
 */
function SignRows({ types, say, t }: { readonly types: readonly string[]; readonly say: Say; readonly t: Parts["t"] }): ReactNode {
  const lines = new Map<string, { hot: boolean; codes: string[] }>();
  for (const type of types) {
    const { text, hot } = describe(type, "write");
    const had = lines.get(text);
    lines.set(text, { hot: (had?.hot ?? false) || hot, codes: [...(had?.codes ?? []), type] });
  }
  return [...lines]
    .sort(([, a], [, b]) => Number(b.hot) - Number(a.hot))
    .map(([text, { hot, codes }]) => (
      <div key={text} className="r key">
        <span className="ico">
          <Icon name="i-key" />
        </span>
        <span className="what">
          {text} <code>{codes.join(" ")}</code>
        </span>
        <span className={hot ? "who hot" : "who"}>{hot ? say("kiln")("敏感") : t("以你的身份")}</span>
      </div>
    ));
}

/** The rows of an app's data on this device, the files it may keep and the topics it may open nearby. */
function grantRows(grants: Grants, say: Say, t: Parts["t"]): RowOf[] {
  const tNear = say("near");
  return [
    ...(grants.data?.read ?? []).map((type): RowOf => ["i-sheet", t("读"), type, t("本机数据")]),
    ...(grants.data?.write ?? []).map((type): RowOf => ["i-sheet", t("写"), type, t("本机数据")]),
    // Files the app may keep (ctx.files): on this device first, then on the city's host once a record refers to them.
    ...(grants.files?.write ?? []).map((type): RowOf => ["i-file", t("存"), type, t("文件，先存本机再送到本城")]),
    // What it opens with 同网 (ctx.near): the devices nearby, and what goes to them end-to-end encrypted.
    ...(grants.near?.topics ?? []).map(
      (topic): RowOf => [
        "i-link",
        tNear("同网", { $ctx: "manifest.name" }),
        topic,
        tNear("发现同一网络或附近的设备，端到端加密传输", { $ctx: "manifest.about" }),
      ],
    ),
  ];
}

/** How many rows an app's grants come to: one for each type it signs, reads or writes, each kind of file, each topic. */
const grantCount = (grants: Grants): number =>
  (grants.keys?.types?.length ?? 0) +
  (grants.data?.read?.length ?? 0) +
  (grants.data?.write?.length ?? 0) +
  (grants.files?.write?.length ?? 0) +
  (grants.near?.topics?.length ?? 0);

/** Whether an app's page has anything under 服务: grants to list, or city services it uses. */
export const usesAny = (l: Listing): boolean => grantCount(l.grants as Grants) > 0 || l.services.length > 0;

/** The city services an app uses, each with whether it can be had here; one it can do without says so. */
function ServiceRows({
  services,
  optional,
  active,
  say,
  t,
}: {
  readonly services: readonly string[];
  readonly optional: readonly string[];
  readonly active: ReadonlySet<string>;
  readonly say: Say;
  readonly t: Parts["t"];
}): ReactNode {
  const tIdentity = say("identity");
  return services.map((svc) => (
    <div key={svc} className="r">
      <span className="ico">
        <Icon name="i-spark" />
      </span>
      <span className="what">
        {optional.includes(svc) ? t("可选服务") : t("服务", { $ctx: "一行：应用要用的城的服务" })} {serviceTitle(say, svc)}
      </span>
      <span className={active.has(svc) ? "who ok" : "who"}>{active.has(svc) ? tIdentity("可用") : tIdentity("不可用")}</span>
    </div>
  ));
}

/**
 * What an app may do with records and files in one line: how many kinds of records it reads or writes, how many
 * of them are sensitive as V0.2 judged it (lib/perm.js), and how many kinds of files it keeps. `hot` is that second
 * number.
 */
function reachOf(grants: Grants, say: Say, t: Parts["t"]): { line: string; hot: number } {
  const tKiln = say("kiln");
  const signs = new Set(grants.keys?.types ?? []);
  const records = new Set([...signs, ...(grants.data?.read ?? []), ...(grants.data?.write ?? [])]);
  const files = new Set(grants.files?.write ?? []);
  // Sensitive as V0.2 judged it: written in the person's name where others read it, or reading who they know,
  // where they went, which city they live in.
  const hot = [...signs].filter((type) => describe(type, "write").hot).length;
  const parts: string[] = [];
  if (records.size > 0)
    parts.push(
      hot > 0 ? tKiln("可读写 {n} 类记录 · {hot} 类敏感", { n: records.size, hot }) : tKiln("可读写 {n} 类记录", { n: records.size }),
    );
  if (files.size > 0) parts.push(t("可存 {n} 类文件", { n: files.size }));
  return { line: parts.join(" · "), hot };
}

/**
 * The app page's 服务: first one line that sums up what the app may do with records and files, then each of them,
 * then the city services it uses.
 */
export function Services({ l, useMarket, useDevice, say, t }: Parts & { readonly l: Listing }): ReactNode {
  const optional = useMarket((m) => m.optional.get(l.cid)) ?? [];
  const active = useDevice((d) => d.services);
  const grants = l.grants as Grants;
  const rows = (
    <>
      <SignRows types={grants.keys?.types ?? []} say={say} t={t} />
      {grantRows(grants, say, t).map((row) => (
        <Row key={row.join(" ")} row={row} />
      ))}
    </>
  );
  const services = <ServiceRows services={l.services} optional={optional} active={active} say={say} t={t} />;
  const { line, hot } = reachOf(grants, say, t);
  // With no line to sum them up (only what it opens nearby), no 权限 line over nothing.
  return (
    <div className="rows">
      {line !== "" && grantCount(grants) > 0 ? (
        <div className={hot > 0 ? "r sum key" : "r sum"}>
          <span className="ico">
            <Icon name={hot > 0 ? "i-key" : "a-sheet"} />
          </span>
          <span className="what">{line}</span>
          <span className="who">{say("kiln")("权限")}</span>
        </div>
      ) : null}
      {rows}
      {services}
    </div>
  );
}

/** The newer version that waits for the person: only what more it asks for, one row each, and one button. */
export function UpdateCard({ l, waiting, ...parts }: Parts & { readonly l: Listing; readonly waiting: Waiting }): ReactNode {
  const { useMarket, useDevice, say, t, update } = parts;
  const optional = useMarket((m) => m.optional.get(l.cid)) ?? [];
  const active = useDevice((d) => d.services);
  const missing = useMissing(useMarket, useDevice)(l);
  const current = l.cid === waiting.listing;
  const grants = waiting.grants as Grants;
  const any = grantCount(grants) > 0 || waiting.services.length > 0;
  return (
    <div className="confirm">
      <div className="head">
        <AppIcon app={l} size="sm" />
        <h4>{t("新版本 {version} 多要了这些", { version: waiting.version })}</h4>
      </div>
      {any ? (
        <div className="rows">
          <SignRows types={grants.keys?.types ?? []} say={say} t={t} />
          {grantRows(grants, say, t).map((row) => (
            <Row key={row.join(" ")} row={row} />
          ))}
          <ServiceRows services={waiting.services} optional={current ? optional : []} active={active} say={say} t={t} />
        </div>
      ) : null}
      <div className="foot">
        <button type="button" className="btn accent" disabled={current && missing.length > 0} onClick={() => void update(l.id)}>
          {t("同意并更新")}
        </button>
      </div>
    </div>
  );
}
