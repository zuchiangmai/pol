/* 水钟的界面。界面插件（index.ts）记、测、导出，这里只管画：
   最上面是这一次打开——大字是桌面出来用了多久，下面一条时间线（连接、等首字节、取页面、第一波、启动、落地），
   一排预算的小标记；请求、设备和网络折着，点开才看。再往下是历次（一条折线，冷启动和回访两种颜色）和测过的网络。
   pol: what a resident sees is how long this opening took, whether it loaded from the network or from this device,
   the past openings, and each network test's latency and speed. The timeline, the budget marks, the requests with
   their paths, and the device and network details are under one 「详细」 fold, closed until opened.
   The two sheets (清空 asks first; a file the page may not download is shown to copy) are the parts library's Sheet. */

import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore, fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { ClockEntry, ClockModel } from "../model.ts";
import "@pol/ui-kit/kiln.css";
import "./clock.css";
import { type Boot, type Check, GROUPS, type Group, type Probe, spread } from "./perf.ts";

/** A file to save, shown to copy instead where the page may not download (it is in a frame). */
export interface Dump {
  readonly name: string;
  readonly text: string;
}

/** What 水钟's registration hands its page (index.ts). */
export interface ClockFace {
  readonly hooks: { readonly log: Source<readonly ClockEntry[]>; readonly probing: Source<boolean> };
  /** Tests the network once; rejects with what went wrong. Resolves at once, with nothing, while a test is under way. */
  probe(): Promise<void>;
  /** Saves every measurement as a file; the file's name and text when the page may not download it. */
  exportJson(): Dump | undefined;
  exportCsv(): Dump | undefined;
  /** Copies `text`; false when the browser would not. */
  copy(text: string): Promise<boolean>;
  clear: ClockModel["clear"];
}

interface ClockUiState {
  asking: boolean;
  dump: Dump | undefined;
}

export const clockUiStore = () =>
  defineStore({
    init: (): ClockUiState => ({ asking: false, dump: undefined }),
    actions: {
      setAsking(state, asking: boolean) {
        state.asking = asking;
      },
      setDump(state, dump: Dump | undefined) {
        state.dump = dump;
      },
    },
  });

interface ClockStoreProps {
  readonly useStore?: SourceHook<ClockUiState>;
  readonly actions?: {
    readonly setAsking: (asking: boolean) => void;
    readonly setDump: (dump: Dump | undefined) => void;
  };
}

type ClockProps = MainProps<ClockFace, "clock"> & ClockStoreProps;
type T = ClockProps["t"];

const unit = (v: number, u: string, digits = 0): string =>
  fmt.number(v, { style: "unit", unit: u, unitDisplay: "narrow", maximumFractionDigits: digits });
const ms = (v: number | null | undefined): string =>
  v == null ? "—" : v >= 1000 ? unit(v / 1000, "second", 2) : unit(Math.round(v), "millisecond");
const kb = (bytes: number | null | undefined): string =>
  bytes == null
    ? "—"
    : bytes >= 1024 * 1024
      ? unit(bytes / 1024 / 1024, "megabyte", 1)
      : unit(bytes / 1024, "kilobyte", bytes < 10240 ? 1 : 0);
/* pol: a probe's rate is in KB/s; from 1024 on it reads in MB/s */
const speed = (kbps: number | null | undefined): string =>
  kbps == null ? "—" : kbps >= 1024 ? unit(kbps / 1024, "megabyte-per-second", 1) : unit(kbps, "kilobyte-per-second");

/* 时间线上的几段：从打开页面算起，每段到哪一刻结束 */
const SEGMENTS: readonly (readonly [string, (t: T) => string, (r: Boot) => number | null])[] = [
  ["conn", (t) => t("连接"), (r) => r.nav.connEnd],
  ["wait", (t) => t("首字节等待"), (r) => r.nav.ttfb],
  ["page", (t) => t("页面获取"), (r) => r.nav.html],
  ["wave", (t) => t("首批请求"), (r) => r.t.boot],
  ["boot", (t) => t("启动"), (r) => r.t.desk],
  ["land", (t) => t("加载页"), (r) => r.t.landed],
];
const BUDGET: Readonly<Record<string, (t: T) => string>> = {
  paint: (t) => t("首帧"),
  desk: (t) => t("桌面"),
  deskWarm: (t) => t("桌面"),
  bytes: (t) => t("关键路径"),
  requests: (t) => t("启动请求"),
  relay: (t) => t("中继"),
  tasks: (t) => t("长任务"),
};
const GROUP: Readonly<Record<Group, (t: T) => string>> = {
  script: (t) => t("脚本"),
  style: (t) => t("样式"),
  lang: (t) => t("语言包"),
  image: (t) => t("图片"),
  api: (t) => t("接口"),
  doc: (t) => t("页面", { $ctx: "请求的一类：网页本身" }),
  other: (t) => t("其他"),
};
const budgetValue = (b: { readonly value: number | null; readonly unit: string }): string =>
  b.value == null ? "—" : b.unit === "ms" ? ms(b.value) : b.unit === "KB" ? unit(b.value, "kilobyte") : fmt.number(b.value);
/* 大字：数字大、单位小（「505 毫秒」「0.51 s」） */
function Big({ text }: { readonly text: string }): ReactNode {
  const m = /^([\d.,\s  ]+)(.*)$/.exec(text);
  return m ? (
    <b>
      {(m[1] ?? "").trim()}
      <small>{(m[2] ?? "").trim()}</small>
    </b>
  ) : (
    <b>{text}</b>
  );
}
const short = (path: string): string => path.replace(/^https?:\/\//, "").split("?")[0] ?? "";
/* pol: the two kinds of opening in plain words: most of the page came over the network, or from this device */
const kindOf = (cold: boolean, t: T): string => (cold ? t("从网络加载") : t("从本机加载"));

function Timeline({ r, t }: { readonly r: Boot; readonly t: T }): ReactNode {
  let prev = 0;
  const segs: [string, (t: T) => string, number, number][] = [];
  for (const [k, label, end] of SEGMENTS) {
    const z = end(r);
    if (z == null || z <= prev) continue;
    segs.push([k, label, prev, z]);
    prev = z;
  }
  const total = prev || 1;
  const paint = r.t.paint;
  return (
    <div className="ck-line">
      <div className="ck-bar" role="img" aria-label={fmt.list(segs.map(([, label, a, z]) => `${label(t)} ${ms(z - a)}`))}>
        {segs.map(([k, , a, z]) => (
          <span key={k} className={`ck-seg ck-${k}`} style={{ width: `${((z - a) / total) * 100}%` }} />
        ))}
        {paint != null && paint < total ? (
          <i className="ck-paint" style={{ left: `${(paint / total) * 100}%` }} title={`${t("首帧")} ${ms(paint)}`} />
        ) : null}
      </div>
      <ol className="ck-legend">
        {segs.map(([k, label, a, z]) => (
          <li key={k}>
            <i className={`ck-dot ck-${k}`} />
            <span>{label(t)}</span>
            <b>{ms(z - a)}</b>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Checks({ budget, t }: { readonly budget: readonly Check[]; readonly t: T }): ReactNode {
  return (
    <ul className="ck-checks">
      {budget.map((b) => (
        <li key={b.key} className={b.ok === null ? "na" : b.ok ? "ok" : "bad"} title={`≤ ${budgetValue({ ...b, value: b.max })}`}>
          <span>{BUDGET[b.key]?.(t) || b.key}</span>
          <b>{budgetValue(b)}</b>
        </li>
      ))}
    </ul>
  );
}

function Requests({ r, t }: { readonly r: Boot; readonly t: T }): ReactNode {
  const cell = (g: { readonly n: number; readonly bytes: number } | undefined): string => (g ? `${g.n} · ${kb(g.bytes)}` : "—");
  const rows = GROUPS.filter((g) => r.crit.groups[g] || r.after.groups[g]);
  return (
    <section className="ck-part">
      <h3>
        {t("请求")}
        <span>{r.crit.n + r.after.n}</span>
      </h3>
      <table className="ck-table">
        <thead>
          <tr>
            <th />
            <th>{t("桌面显示前")}</th>
            <th>{t("桌面显示后")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g}>
              <th>{GROUP[g](t)}</th>
              <td>{cell(r.crit.groups[g])}</td>
              <td>{cell(r.after.groups[g])}</td>
            </tr>
          ))}
          <tr className="ck-sum">
            <th />
            <td>{cell({ n: r.crit.n, bytes: r.crit.bytes })}</td>
            <td>{cell({ n: r.after.n, bytes: r.after.bytes })}</td>
          </tr>
        </tbody>
      </table>
      {r.top.length ? (
        <ol className="ck-top">
          {r.top.map(([p, bytes, start, dur]) => (
            <li key={p + String(start)}>
              <code>{short(p)}</code>
              <b>{kb(bytes)}</b>
              <span>{ms(dur)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function Device({ r, t }: { readonly r: Boot; readonly t: T }): ReactNode {
  const e = r.env || {};
  const n = e.net;
  const rows: [string, string][] = [
    [
      t("网络"),
      n
        ? [n.type, n.rtt != null ? ms(n.rtt) : "", n.down != null ? unit(n.down, "megabit-per-second", 1) : "", n.save ? "save-data" : ""]
            .filter(Boolean)
            .join(" · ")
        : "—",
    ],
    [t("协议"), [r.nav.proto, r.nav.worker ? t("离线缓存") : ""].filter(Boolean).join(" · ") || "—"],
    [
      t("设备"),
      [
        e.cores ? `${e.cores} × CPU` : "",
        e.memory ? unit(e.memory, "gigabyte") : "",
        e.screen ? `${e.screen[0]}×${e.screen[1]} @${e.screen[2]}x` : "",
      ]
        .filter(Boolean)
        .join(" · ") || "—",
    ],
    [t("存储"), e.usage != null ? kb(e.usage) + (e.quota ? ` / ${kb(e.quota)}` : "") : "—"],
    /* pol: the version of the page the opening was measured on (index.ts keeps it as build); the language is not a version */
    [t("版本"), e.build || "—"],
  ];
  return (
    <section className="ck-part">
      <h3>{t("设备与网络")}</h3>
      <dl className="ck-kv">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {e.ua ? <p className="ck-ua">{e.ua}</p> : null}
    </section>
  );
}

/* What a developer reads, laid out flat: this opening's timeline and budget marks, its requests, the device */
function More({ r, t }: { readonly r: Boot; readonly t: T }): ReactNode {
  return (
    <section className="ck-past ck-more">
      <h2>{t("详细")}</h2>
      <Timeline r={r} t={t} />
      <Checks budget={r.budget} t={t} />
      <Requests r={r} t={t} />
      <Device r={r} t={t} />
    </section>
  );
}

/* 历次：桌面出来用了多久，一个点一次；冷启动和回访两种颜色，虚线是回访的预算 */
function Spark({ boots, t }: { readonly boots: readonly Boot[]; readonly t: T }): ReactNode {
  const pts = boots.slice(-60);
  const W = 320;
  const H = 64;
  if (pts.length < 2) return null;
  const top = Math.max(800, ...pts.map((r) => r.t.desk || 0)) * 1.1;
  const x = (i: number): number => 4 + (i * (W - 8)) / (pts.length - 1);
  const y = (v: number | null): number => H - 4 - ((v || 0) / top) * (H - 8);
  return (
    <svg className="ck-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("历次")}>
      <line x1="0" x2={W} y1={y(800)} y2={y(800)} className="ck-limit" />
      <polyline points={pts.map((r, i) => `${x(i)},${y(r.t.desk)}`).join(" ")} className="ck-trace" />
      {pts.map((r, i) => (
        <circle key={`${r.at}:${r.t.desk}:${r.cold}`} cx={x(i)} cy={y(r.t.desk)} r="2.6" className={r.cold ? "cold" : "warm"} />
      ))}
    </svg>
  );
}

const isBoot = (r: ClockEntry): r is ClockEntry & Boot => r.kind === "boot";
const isProbe = (r: ClockEntry): r is ClockEntry & Probe => r.kind === "probe";
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function ClockPage({
  useLog,
  useProbing,
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  probe,
  exportJson,
  exportCsv,
  copy,
  clear,
  toast,
  t,
}: ClockProps): ReactNode {
  const list = useLog((l) => l);
  const busy = useProbing((p) => p);
  const title = useApps((apps) => apps.find((a) => a.name === "clock")?.title ?? "clock");
  const boots = useMemo((): readonly Boot[] => list.filter(isBoot), [list]);
  const probes = useMemo((): readonly Probe[] => list.filter(isProbe).slice().reverse(), [list]);
  const [localAsking, setLocalAsking] = useState(false);
  const [localDump, setLocalDump] = useState<Dump | undefined>(undefined);
  const fallbackStore: SourceHook<ClockUiState> = (pick) => pick({ asking: localAsking, dump: localDump });
  const readStore = useStore ?? fallbackStore;
  const asking = readStore((s) => s.asking);
  const dump = readStore((s) => s.dump);
  const setAsking = actions ? actions.setAsking : setLocalAsking;
  const setDump = actions ? actions.setDump : setLocalDump;
  const now = boots[boots.length - 1];
  const warm = spread(boots.filter((r) => !r.cold).map((r) => r.t.desk));
  const cold = spread(boots.filter((r) => r.cold).map((r) => r.t.desk));
  const test = (): void => {
    probe().catch((e: unknown) => toast(t("测试失败：{why}", { why: said(e) }), true));
  };
  const barActions = (
    <>
      {list.length ? (
        <div className="ck-data links">
          <button type="button" className="link" onClick={() => setDump(exportJson())}>
            JSON
          </button>
          <button type="button" className="link" onClick={() => setDump(exportCsv())}>
            CSV
          </button>
          <button type="button" className="link danger" onClick={() => setAsking(true)}>
            {t("清空")}
          </button>
        </div>
      ) : null}
      <button type="button" className="ck-probe" disabled={busy} onClick={test}>
        {busy ? t("正在测试…") : t("测试网络")}
      </button>
    </>
  );
  const plain = <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go("/") }} actions={barActions} />;
  const bar =
    renderFactorySlot(
      "city.bar",
      { title, picture: { app: { icon: "p-clepsydra", color: "teal" } }, actions: barActions },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  return (
    <div className="frame">
      {bar}
      {line}
      <div className="ck">
        {!now && !probes.length ? <p className="empty">{t("暂无记录")}</p> : null}

        {now ? (
          <section className="ck-now">
            <div className="ck-big">
              <Big text={ms(now.t.desk)} />
              <span>{t("打开用时")}</span>
              <i className={`ck-tag ${now.cold ? "cold" : "warm"}`}>{kindOf(now.cold, t)}</i>
              <time className="grow">{fmt.stamp(now.at)}</time>
            </div>
            <More r={now} t={t} />
          </section>
        ) : null}

        {boots.length > 1 ? (
          <section className="ck-past">
            <h2>
              {t("历次")}
              <span>{t("{n} 次", { n: boots.length })}</span>
            </h2>
            <Spark boots={boots} t={t} />
            <dl className="ck-stats">
              {warm ? (
                <div>
                  <dt>
                    <i className="ck-dot warm" />
                    {kindOf(false, t)}
                  </dt>
                  <dd>{t("通常 {time}", { time: ms(warm.p50) })}</dd>
                </div>
              ) : null}
              {cold ? (
                <div>
                  <dt>
                    <i className="ck-dot cold" />
                    {kindOf(true, t)}
                  </dt>
                  <dd>{t("通常 {time}", { time: ms(cold.p50) })}</dd>
                </div>
              ) : null}
            </dl>
            <ol className="ck-rows">
              {boots
                .slice(-40)
                .reverse()
                .map((r) => (
                  <li key={`${r.at}:${r.t.desk}:${r.cold}`}>
                    <time>{fmt.stamp(r.at)}</time>
                    <i className={`ck-dot ${r.cold ? "cold" : "warm"}`} role="img" aria-label={kindOf(r.cold, t)} />
                    <b>{ms(r.t.desk)}</b>
                  </li>
                ))}
            </ol>
          </section>
        ) : null}

        {probes.length ? (
          <section className="ck-past">
            <h2>{t("网络")}</h2>
            <ol className="ck-rows ck-probes">
              {probes.slice(0, 20).map((p) => (
                <li key={`${p.at}:${p.rtt}:${p.rate}`}>
                  <time>{fmt.stamp(p.at)}</time>
                  <span>
                    {t("延迟")} <b>{ms(p.rtt)}</b>
                  </span>
                  <span>
                    {t("下载速度")} <b>{speed(p.rate)}</b>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
      </div>
      <Clear open={asking} onOpenChange={setAsking} clear={clear} t={t} />
      <Copy dump={dump} onClose={() => setDump(undefined)} copy={copy} toast={toast} t={t} />
    </div>
  );
}

/** 清空 asks first: the measures go only on 清空. */
function Clear({
  open,
  onOpenChange,
  clear,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly clear: () => Promise<void>;
  readonly t: T;
}): ReactNode {
  const yes = async (): Promise<void> => {
    await clear();
    onOpenChange(false);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("清空本机记录？")}
      description={t("删除后无法恢复", { $key: true })}
      closeLabel={t("取消")}
      closable={false}
      actions={
        <div className="ck-sheet-acts">
          <Button variant="danger" data-yes onClick={() => void yes()}>
            {t("清空")}
          </Button>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("取消")}
          </Button>
        </div>
      }
    />
  );
}

/** A file the page may not download (it is in a frame), shown to copy (its words are the shared ones). */
function Copy({
  dump,
  onClose,
  copy,
  toast,
  t,
}: {
  readonly dump: Dump | undefined;
  readonly onClose: () => void;
  readonly copy: (text: string) => Promise<boolean>;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const pre = useRef<HTMLPreElement>(null);
  const take = async (): Promise<void> => {
    if (!dump) return;
    if (await copy(dump.text)) return toast(t("已复制"));
    // The browser would not copy: the text is selected, for the person to copy.
    const node = pre.current;
    const selection = globalThis.getSelection?.();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    toast(t("已选中，请手动复制"));
  };
  return (
    <Sheet
      open={dump !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={dump?.name ?? ""}
      closeLabel={t("关闭")}
      closable={false}
      actions={
        <div className="ck-sheet-acts">
          <Button variant="primary" onClick={() => void take()}>
            {t("复制")}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t("关闭")}
          </Button>
        </div>
      }
    >
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text that scrolls is reached by keyboard */}
      <pre ref={pre} className="ck-dump" tabIndex={0}>
        {dump?.text}
      </pre>
    </Sheet>
  );
}
