// An app's 权限 on its page: what the app asks for, in up to four groups of
// plain words (signing as the person, data on this device, files, the city's
// services), each a short title and one sentence; and under it 明细, one flat
// row per group with the same words and the codes at the end. The codes are
// said only there. What signing a record type as the person means is said as
// V0.2 said it (@pol/locale/perm describe, in its domain, so it is translated).
// What the app opens nearby (同网) has no group of its own: its row is in 明细.
//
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

/** One line of a group: what, then what it means. `tone` marks a service the city has not loaded. */
interface Line {
  readonly what: string;
  readonly means: string;
  readonly tone?: "warn" | "danger";
}

/** One group of 权限, and its row in 明细. */
interface Group {
  readonly kind: "sign" | "local" | "files" | "services";
  readonly title: string;
  readonly icon: string;
  readonly lines: readonly Line[];
}

/** One row of 明细: the kind, the words, the codes. */
interface DetailRow {
  readonly kind: string;
  readonly words: string;
  readonly codes: readonly string[];
}

const unique = (xs: readonly string[]): string[] => [...new Set(xs)];

/** An app's groups of 权限 and its rows of 明细, from its listing and what the city has loaded here. */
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
    // What signing a type means: V0.2's sentence; for a type of the app's own, which V0.2 has no sentence for, the word
    // the app declares for it (its name, for one that came with pol, in the person's language); else V0.2's general line.
    const signed = (type: string): string => {
      const said = describe(type, "write");
      const word = said.own ? (l.types ?? []).find((x) => x.type === type)?.word : undefined;
      if (!word) return said.text;
      return spaced(t("写入{word}的记录", { word: l.publisher === POL && word === l.title ? titleOf(say, l) : word }));
    };
    // Who can read what is signed, from the type's declared reach where the listing carries it.
    const open = (l.types ?? []).some((x) => signs.includes(x.type) && x.reach === "public");
    groups.push({
      kind: "sign",
      title: t("以你的身份签名"),
      icon: "i-key",
      lines: unique(signs.map(signed)).map((what, i, all) => ({
        what,
        means: open && i === all.length - 1 ? t("签名的记录公开，城里的人都能看到。") : "",
      })),
    });
    rows.push({
      kind: t("签名", { $ctx: "明细：应用以本人的身份签名的记录" }),
      words: t("{n} 类记录", { n: signs.length }),
      codes: signs,
    });
  }

  const writes = unique(grants.data?.write ?? []);
  const local = unique([...(grants.data?.read ?? []), ...writes]);
  if (local.length > 0) {
    const what = writes.length > 0 ? t("读写 {n} 类数据", { n: local.length }) : t("读取 {n} 类数据", { n: local.length });
    groups.push({ kind: "local", title: t("本机数据"), icon: "a-sheet", lines: [{ what, means: t("只保存在本机。") }] });
    rows.push({ kind: t("本机数据"), words: what, codes: local });
  }

  const files = unique(grants.files?.write ?? []);
  if (files.length > 0) {
    const kinds = fmt.list(fileKinds(say, files));
    groups.push({
      kind: "files",
      title: t("文件", { $ctx: "应用页：权限的一组，应用保存的文件" }),
      icon: "i-file",
      lines: [{ what: t("保存{kinds}", { kinds }), means: t("先存本机，再送到本城主机。") }],
    });
    rows.push({ kind: t("文件", { $ctx: "应用页：权限的一组，应用保存的文件" }), words: kinds, codes: files });
  }

  const topics = unique(grants.near?.topics ?? []);
  if (topics.length > 0) {
    const tNear = say("near");
    rows.push({
      kind: tNear("同网", { $ctx: "manifest.name" }),
      words: tNear("发现同一网络或附近的设备，端到端加密传输", { $ctx: "manifest.about" }),
      codes: topics,
    });
  }

  if (l.services.length > 0) {
    const named = (svc: string): string =>
      optional.includes(svc) ? t("{name}（可选）", { name: serviceTitle(say, svc) }) : serviceTitle(say, svc);
    // The ones it cannot run without that the city has not loaded first, then those it can do without, then the loaded.
    const needed = l.services.filter((svc) => !active.has(svc) && !optional.includes(svc));
    const spare = l.services.filter((svc) => !active.has(svc) && optional.includes(svc));
    const loaded = l.services.filter((svc) => active.has(svc));
    const lines: Line[] = [];
    if (needed.length > 0) lines.push({ what: fmt.list(needed.map(named)), means: t("本城未加载。"), tone: "danger" });
    if (spare.length > 0)
      lines.push({ what: fmt.list(spare.map(named)), means: t("本城未加载。应用仍可使用，用到它的功能不可用。"), tone: "warn" });
    if (loaded.length > 0) lines.push({ what: fmt.list(loaded.map(named)), means: t("本城已加载。") });
    groups.push({ kind: "services", title: t("本城的服务"), icon: "i-spark", lines });
    rows.push({ kind: t("服务"), words: fmt.list(l.services.map(named)), codes: l.services });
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
          <h4>{say("kiln")("权限")}</h4>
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
        <h5>{t("明细")}</h5>
        {rows.map((row) => (
          <div key={row.kind} className="dt">
            <span className="k">{row.kind}</span>
            <span>{row.words}</span>
            {/* Each code whole where it can be: the line breaks between codes, and inside one only when it is longer than the line. */}
            <code>
              {row.codes.map((code, i) => (
                <span key={code}>
                  {i > 0 ? " " : null}
                  <span className="code">
                    {/* A long code (a media type) breaks after a dot or a slash before it breaks anywhere else. */}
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
