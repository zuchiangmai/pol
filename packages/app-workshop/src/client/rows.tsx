// The words of `t`: pol-workshop.

import type { Waiting } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { describe } from "@pol/locale/perm";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import { AppIcon, type Parts, useMissing } from "./parts.tsx";
import { type Say, serviceTitle } from "./words.tsx";

/** The grants the workshop shows (an app's row's intercept): what it signs, its data on this device, the files it keeps, what it opens nearby. */
export interface Grants {
  readonly keys?: { readonly types?: readonly string[] };
  readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
  readonly files?: { readonly write?: readonly string[] };
  readonly near?: { readonly topics?: readonly string[] };
}

type RowOf = readonly [icon: string, verb: string, what: string, who: string];

function Row({ row: [ico, verb, what, who] }: { readonly row: RowOf }): ReactNode {
  return (
    <div className={ico === "i-key" ? "r key" : "r"}>
      <span className="ico">
        <Icon name={ico === "i-sheet" ? "a-sheet" : ico} />
      </span>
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
        <span className={hot ? "who hot" : "who"}>{hot ? say("kiln")("Sensitive") : t("As you")}</span>
      </div>
    ));
}

function grantRows(grants: Grants, say: Say, t: Parts["t"]): RowOf[] {
  const tNear = say("near");
  return [
    ...(grants.data?.read ?? []).map((type): RowOf => ["i-sheet", t("Read"), type, t("Data on this device")]),
    ...(grants.data?.write ?? []).map((type): RowOf => ["i-sheet", t("Write"), type, t("Data on this device")]),
    ...(grants.files?.write ?? []).map(
      (type): RowOf => ["i-file", t("Store"), type, t("Files, kept on this device and then sent to the city")],
    ),
    ...(grants.near?.topics ?? []).map(
      (topic): RowOf => [
        "i-link",
        tNear("Same Network", { $ctx: "manifest.name" }),
        topic,
        tNear("Finds devices on the same network or nearby and transfers with end-to-end encryption.", { $ctx: "manifest.about" }),
      ],
    ),
  ];
}

const grantCount = (grants: Grants): number =>
  (grants.keys?.types?.length ?? 0) +
  (grants.data?.read?.length ?? 0) +
  (grants.data?.write?.length ?? 0) +
  (grants.files?.write?.length ?? 0) +
  (grants.near?.topics?.length ?? 0);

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
        {optional.includes(svc) ? t("Optional service") : t("Service", { $ctx: "Row: city services the app uses" })}{" "}
        {serviceTitle(say, svc)}
      </span>
      <span className={active.has(svc) ? "who ok" : "who"}>{active.has(svc) ? tIdentity("Available") : tIdentity("Unavailable")}</span>
    </div>
  ));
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
        <h4>{t("Version {version} asks for more", { version: waiting.version })}</h4>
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
          {t("Approve and Update")}
        </button>
      </div>
    </div>
  );
}
