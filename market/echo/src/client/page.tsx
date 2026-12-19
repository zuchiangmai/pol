import { recordSlug } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import type { EchoProviderId } from "@pol/contract/svc/echo";
import type { MainProps, Source } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import type {
  Echo,
  EchoAddLinkOptions,
  EchoCreatorHandle,
  EchoEventReport,
  EchoJudgeMeta,
  EchoMentionRole,
  EchoPref,
  EchoProcessStep,
  EchoRecap,
  EchoRecapCredits,
  EchoSeed,
  EchoVerdict,
  EchoViewpoint,
  EchoWatchInput,
} from "../model.ts";
import { echoCodeMap, WatchReportView } from "./event.tsx";
import { SettingsSheet } from "./sheets-admin.tsx";
import type { EchoStoreProps } from "./store.ts";
import { AddAccountSheet, EchoWorkbench, EditAccountSheet, EditEntitySheet, NewEntitySheet } from "./workbench.tsx";
import "@pol/ui-kit/kiln.css";
import "./echo.css";

export type ShareCardRatio = "card" | "og";

export interface EchoFace {
  readonly hooks: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref>; readonly recap: Source<EchoRecap> };
  setPref(key: "period" | "sort" | "intro" | "dismissedJobAt", value: string | boolean | number): Promise<void>;
  saveSeed(eventId: string, patch: Partial<EchoSeed>): Promise<void>;
  saveWatch(input: EchoWatchInput, existingId?: string): Promise<string>;
  deleteWatch(targetId: string): Promise<void>;
  saveAccount(input: {
    readonly accounts: readonly EchoCreatorHandle[];
    readonly entityIds?: readonly string[];
    readonly newEntityTitle?: string;
  }): Promise<{ readonly keys: readonly string[]; readonly entityIds: readonly string[] }>;
  setAccountEntities(input: {
    readonly accountKey: string;
    readonly entityIds: readonly string[];
    readonly newEntityTitle?: string;
  }): Promise<{ readonly key: string; readonly entityIds: readonly string[] }>;
  removeAccount(accountKey: string): Promise<void>;
  saveEventStructure(
    targetId: string,
    patch: { readonly steps?: readonly EchoProcessStep[]; readonly viewpoints?: readonly EchoViewpoint[] },
  ): Promise<void>;
  addLink(targetId: string, url: string, opts?: EchoAddLinkOptions): Promise<void>;
  judge(targetId: string, keys: readonly string[], verdict: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta): Promise<void>;
  revisit(targetId: string): Promise<number>;
  keep(targetId: string, keys: readonly string[], hide: boolean): Promise<void>;
  saveNote(targetId: string, text: string, credits?: EchoRecapCredits): Promise<void>;
  publishNote(targetId: string, title: string, text: string, credits?: EchoRecapCredits): Promise<void>;
  suggest(targetId: string, terms: readonly string[]): Promise<string[]>;
  listen(eventId: string, seed: EchoSeed, maxCalls: number): Promise<void>;
  listenWatch(watchId: string, maxCalls: number): Promise<void>;
  stop(targetId: string): Promise<void>;
  refreshService(): Promise<void>;
  setProviderKey(provider: EchoProviderId, key: string): Promise<void>;
  saveCaps(run: number, month: number): Promise<void>;
  shareCard(report: EchoEventReport, ratio: ShareCardRatio): Promise<string>;
  keys(heard: (e: KeyboardEvent) => void): () => void;
  print(): void;
  backTo(fallback: InternalRoute): InternalRoute;
}

export type EchoProps = MainProps<EchoFace, "echo"> & EchoStoreProps;
export type T = EchoProps["t"];

export function EchoPage(props: EchoProps): ReactNode {
  const { useEcho, useApps, useCity, renderFactorySlot, go, sub, t } = props;
  const city = useEcho((s) => s.city);
  const echoLoading = useEcho((s) => s.loaded === false || s.syncing === true);
  const steward = useEcho((s) => s.steward);
  const viewerRole = useEcho((s) => s.viewerRole);
  const closed = useCity((c) => c.closed !== undefined);

  const title = useApps((apps) => apps.find((a) => a.name === "echo")?.title ?? t("Echo"));
  const parts = (sub || "").split("/");
  const kind = parts[0] ?? "";
  const id = parts[1] ?? "";
  const panel = parts[2] ?? "";

  const frameRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    void kind;
    void id;
    if (frameRef.current) frameRef.current.scrollTop = 0;
  }, [kind, id]);

  const isDirectReport = (kind === "e" || kind === "w") && Boolean(id);
  const subTitle = useEcho((s) => {
    if (!isDirectReport) return undefined;
    const codes = echoCodeMap(s);
    return s.watches.find((w) => w.id === id || w.eventRef === id || recordSlug(w.id, w.title, codes) === id)?.title;
  });
  const from = props.backTo(isDirectReport ? "/echo" : "/");
  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={from === "/" ? { label: t("Home"), go: () => go("/") } : { label: t("Back"), go: () => (props.up ? props.up(from) : go(from)) }}
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      picture: { app: { icon: "p-echo", color: "ink" } },
      ...(from === "/" ? {} : { goBack: from }),
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});

  const routeKind: "" | "accounts" | "posts" =
    kind === "accounts" || kind === "add-account" || kind === "link" ? "accounts" : kind === "posts" ? "posts" : "";

  const body = echoLoading ? (
    isDirectReport ? (
      <SectionSkeleton variant="reader" label={subTitle ?? title} />
    ) : (
      <EchoWorkbench {...props} routeKind={routeKind} accountKey={kind === "accounts" ? id : ""} closed={closed} loading />
    )
  ) : !city ? (
    <p className="ec-empty">{t("Choose a city first.")}</p>
  ) : isDirectReport ? (
    <div className="ec">
      <WatchReportView key={id} {...props} id={id} panel={panel} />
    </div>
  ) : (
    <EchoWorkbench {...props} routeKind={routeKind} accountKey={kind === "accounts" ? id : ""} closed={closed} />
  );

  return (
    <div className="frame ec-frame" ref={frameRef}>
      {bar}
      {line}
      {body}
      {city && kind === "new" && !closed && steward ? <NewEntitySheet {...props} /> : null}
      {city && kind === "edit" && !closed && viewerRole !== "visitor" ? <EditEntitySheet {...props} targetId={id} /> : null}
      {city && kind === "add-account" && !closed && viewerRole !== "visitor" ? <AddAccountSheet {...props} /> : null}
      {city && kind === "link" && !closed && viewerRole !== "visitor" ? <EditAccountSheet {...props} accountKey={id} /> : null}
      {city && steward && kind === "settings" && !closed ? <SettingsSheet {...props} /> : null}
    </div>
  );
}
