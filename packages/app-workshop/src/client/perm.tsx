// The words of `t`: pol-workshop.

import type { Listing } from "@pol/contract/market";
import { describe } from "@pol/locale/perm";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import { POL } from "../model.ts";
import type { Parts } from "./parts.tsx";
import type { Grants } from "./rows.tsx";
import { fileKinds, serviceTitle, spaced, titleOf } from "./words.tsx";

interface Line {
  readonly what: string;
  readonly means: string;
  readonly tone?: "warn" | "danger";
}

interface Group {
  readonly kind: "sign" | "local" | "files" | "services";
  readonly title: string;
  readonly icon: string;
  readonly lines: readonly Line[];
}

interface DetailRow {
  readonly kind: string;
  readonly words: string;
  readonly codes: readonly string[];
}

const unique = (xs: readonly string[]): string[] => [...new Set(xs)];

function permissionsOf(
  l: Listing,
  optional: readonly string[],
  active: ReadonlySet<string>,
  { say, t }: Pick<Parts, "say" | "t">,
): { readonly groups: readonly Group[]; readonly rows: readonly DetailRow[] } {
  const grants = l.grants as Grants;
  const groups: Group[] = [];
  const rows: DetailRow[] = [];

  const signs = unique(grants.keys?.types ?? []);
  if (signs.length > 0) {
    const signed = (type: string): string => {
      const said = describe(type, "write");
      const word = said.own ? (l.types ?? []).find((x) => x.type === type)?.word : undefined;
      if (!word) return said.text;
      return spaced(t("Write {word} records", { word: l.publisher === POL && word === l.title ? titleOf(say, l) : word }));
    };
    const open = (l.types ?? []).some((x) => signs.includes(x.type) && x.reach === "public");
    groups.push({
      kind: "sign",
      title: t("Signs as you"),
      icon: "i-key",
      lines: unique(signs.map(signed)).map((what, i, all) => ({
        what,
        means: open && i === all.length - 1 ? t("Signed records are public. Everyone in the city can see them.") : "",
      })),
    });
    rows.push({
      kind: t("Signs", { $ctx: "Detail: records the app signs as the person" }),
      words: t("{n, plural, one {# kind of record} other {# kinds of records}}", { n: signs.length }),
      codes: signs,
    });
  }

  const writes = unique(grants.data?.write ?? []);
  const local = unique([...(grants.data?.read ?? []), ...writes]);
  if (local.length > 0) {
    const what =
      writes.length > 0
        ? t("Reads and writes {n, plural, one {# kind of data} other {# kinds of data}}", { n: local.length })
        : t("Reads {n, plural, one {# kind of data} other {# kinds of data}}", { n: local.length });
    groups.push({
      kind: "local",
      title: t("Data on this device"),
      icon: "a-sheet",
      lines: [{ what, means: t("Kept only on this device.") }],
    });
    rows.push({ kind: t("Data on this device"), words: what, codes: local });
  }

  const files = unique(grants.files?.write ?? []);
  if (files.length > 0) {
    const kinds = fmt.list(fileKinds(say, files));
    groups.push({
      kind: "files",
      title: t("Files", { $ctx: "App page: a permission group, files the app stores" }),
      icon: "i-file",
      lines: [{ what: t("Saves {kinds}", { kinds }), means: t("Saved on this device first, then sent to the city’s server.") }],
    });
    rows.push({ kind: t("Files", { $ctx: "App page: a permission group, files the app stores" }), words: kinds, codes: files });
  }

  const topics = unique(grants.near?.topics ?? []);
  if (topics.length > 0) {
    const tNear = say("near");
    rows.push({
      kind: tNear("Same Network", { $ctx: "manifest.name" }),
      words: tNear("Finds devices on the same network or nearby and transfers with end-to-end encryption.", { $ctx: "manifest.about" }),
      codes: topics,
    });
  }

  if (l.services.length > 0) {
    const named = (svc: string): string =>
      optional.includes(svc) ? t("{name} (optional)", { name: serviceTitle(say, svc) }) : serviceTitle(say, svc);
    const needed = l.services.filter((svc) => !active.has(svc) && !optional.includes(svc));
    const spare = l.services.filter((svc) => !active.has(svc) && optional.includes(svc));
    const loaded = l.services.filter((svc) => active.has(svc));
    const lines: Line[] = [];
    if (needed.length > 0) lines.push({ what: fmt.list(needed.map(named)), means: t("Not loaded in this city."), tone: "danger" });
    if (spare.length > 0)
      lines.push({
        what: fmt.list(spare.map(named)),
        means: t("Not loaded in this city. The app still works, but the features that use it aren’t available."),
        tone: "warn",
      });
    if (loaded.length > 0) lines.push({ what: fmt.list(loaded.map(named)), means: t("Loaded in this city.") });
    groups.push({ kind: "services", title: t("City Services"), icon: "i-spark", lines });
    rows.push({ kind: t("Services"), words: fmt.list(l.services.map(named)), codes: l.services });
  }
  return { groups, rows };
}

/** 权限 and 明细 on an app's page; nothing when the app asks for nothing. */
export function Permissions({ l, useMarket, useDevice, say, t }: Parts & { readonly l: Listing }): ReactNode {
  const optional = useMarket((m) => m.optional.get(l.cid)) ?? [];
  const active = useDevice((d) => d.services);
  const { groups, rows } = permissionsOf(l, optional, active, { say, t });
  if (groups.length === 0 && rows.length === 0) return null;
  return (
    <>
      {groups.length > 0 ? (
        <section className="ws-perm">
          <h4>{say("kiln")("Permissions")}</h4>
          <div className="ws-groups">
            {groups.map((g) => (
              <div key={g.kind} className={`ws-group ${g.kind}${g.lines.some((x) => x.tone) ? " warn" : ""}`}>
                <div className="h">
                  <Icon name={g.icon} />
                  {g.title}
                </div>
                {g.lines.map((line) => (
                  <div key={line.what} className="line">
                    <div className="t">{line.what}</div>
                    {line.means ? <div className={line.tone ? `d ${line.tone}` : "d"}>{line.means}</div> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <section className="ws-details">
        <h5>{t("Details")}</h5>
        {rows.map((row) => (
          <div key={row.kind} className="dt">
            <span className="k">{row.kind}</span>
            <span>{row.words}</span>
            <code>
              {row.codes.map((code, i) => (
                <span key={code}>
                  {i > 0 ? " " : null}
                  <span className="code">
                    {(code.length > 32 ? code.split(/(?<=[./])/) : [code]).map((part, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one code, in order, never reordered
                      <span key={j}>
                        {j > 0 ? <wbr /> : null}
                        {part}
                      </span>
                    ))}
                  </span>
                </span>
              ))}
            </code>
          </div>
        ))}
      </section>
    </>
  );
}
