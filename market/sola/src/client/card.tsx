import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type {} from "@pol/ui-widgets/model";
import { type ReactNode, useMemo, useState } from "react";
import type { SolaEvent, SolaLayer, SolaSent } from "../model.ts";
import "./card.css";

export interface SolaCardFace {
  readonly hooks: {
    readonly layer: Source<SolaLayer>;
  };
}

export interface SolaQuickFace extends SolaCardFace {
  readonly retry: (e: SolaEvent) => Promise<void>;
}

type CardProps = EntryProps<"desk.widget", SolaCardFace, never, "sola">;
type QuickProps = EntryProps<"desk.quick", SolaQuickFace, never, "sola">;

export type SolaHealthKind = "healthy" | "token" | "disconnected" | "failed";

export interface SolaFailedItem {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly event: SolaEvent | undefined;
}

export interface SolaTelemetry {
  readonly loaded: boolean;
  readonly kind: SolaHealthKind;
  readonly alert: boolean;
  readonly dots: "● ● ● ● ●" | "● ● ✕ ✕ ✕";
  readonly synced: number;
  readonly queued: number;
  readonly failed: number;
  readonly unsent: number;
  readonly groupLabel: string;
  readonly accountLabel: string;
  readonly failedItems: readonly SolaFailedItem[];
}

function unrecordedQueuedCount(layer: SolaLayer, recordedIds: ReadonlySet<string>): number {
  if (!layer.city || !layer.bind || layer.rule.policy === "off") return 0;
  let count = 0;
  for (const ev of layer.events.values()) {
    if (recordedIds.has(ev.id)) continue;
    if (ev.polis !== layer.city.id || ev.src !== null || ev.trash || ev.state === "cancelled") continue;
    if (ev.scope !== "public" || ev.review !== "ok") continue;
    if (ev.space && ev.space.standing !== "ok") continue;
    const pick = layer.picks.get(ev.id);
    if (pick?.host === false) continue;
    const cityOn = pick?.city ?? layer.rule.policy === "auto";
    if (!cityOn) continue;
    count += 1;
  }
  return count;
}

export function solaTelemetryOf(layer: SolaLayer): SolaTelemetry {
  if (layer.city === null) {
    return {
      loaded: false,
      kind: "healthy",
      alert: false,
      dots: "● ● ● ● ●",
      synced: 0,
      queued: 0,
      failed: 0,
      unsent: 0,
      groupLabel: "",
      accountLabel: "",
      failedItems: [],
    };
  }

  const entries = Object.entries(layer.status?.events ?? {}) as readonly (readonly [string, SolaSent])[];
  const recordedIds = new Set(entries.map(([id]) => id));
  let synced = 0;
  let queued = 0;
  const failedItems: SolaFailedItem[] = [];

  for (const [id, sent] of entries) {
    if (sent.state === "sent") synced += 1;
    else if (sent.state === "queued" || sent.state === "pending") queued += 1;
    else if (sent.state === "failed") {
      const ev = layer.events.get(id);
      failedItems.push({
        id,
        title: ev?.title || id,
        why: sent.why === "auth" ? "auth" : sent.said || "failed",
        event: ev,
      });
    }
  }

  queued += unrecordedQueuedCount(layer, recordedIds);
  const failed = failedItems.length;
  const unsent = failed + queued;

  const tokenExpired = layer.status?.broken === true || failedItems.some((item) => item.why === "auth");
  const disconnected = !layer.served || layer.bind === null || layer.status === null || !layer.status.on || layer.status.account === null;
  const hasFailures = failed > 0 || layer.status?.auto?.ok === false;

  const kind: SolaHealthKind = tokenExpired ? "token" : disconnected ? "disconnected" : hasFailures ? "failed" : "healthy";
  const alert = kind !== "healthy";
  const acct = layer.status?.account ?? layer.bind?.account ?? null;

  return {
    loaded: true,
    kind,
    alert,
    dots: alert ? "● ● ✕ ✕ ✕" : "● ● ● ● ●",
    synced,
    queued,
    failed,
    unsent,
    groupLabel: layer.bind ? `${layer.bind.group.nickname} (@${layer.bind.group.name})` : "",
    accountLabel: acct?.name ? `@${acct.name}` : "",
    failedItems,
  };
}

function stateHeadline(tel: SolaTelemetry, t: CardProps["t"]): string {
  if (tel.kind === "token") return t("Token expired");
  if (tel.kind === "disconnected") return t("Disconnected");
  if (tel.kind === "failed") {
    return tel.failed > 0 ? t("{n} failed", { n: tel.failed }) : t("Sync error");
  }
  return t("Connected");
}

function countsLine(tel: SolaTelemetry, t: CardProps["t"]): string {
  if (tel.unsent > 0 && tel.synced > 0) {
    return t("{synced} synced · {unsent} unsent", { synced: tel.synced, unsent: tel.unsent });
  }
  if (tel.unsent > 0) return t("{n} unsent", { n: tel.unsent });
  return t("{n} synced", { n: tel.synced });
}

export function SolaCard({ mark, name, useLayer, t }: CardProps): ReactNode {
  const layer = useLayer((l) => l);
  const tel = useMemo(() => solaTelemetryOf(layer), [layer]);

  if (!tel.loaded) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/curate/sola" />
        <SectionSkeleton variant="rows" />
      </DeskCard>
    );
  }

  const href = tel.kind === "token" || tel.kind === "disconnected" ? "/embassy/channels" : "/curate/sola";

  if (tel.alert) {
    return (
      <DeskCard tinted>
        <DeskHead mark={mark} name={name} href={href} />
        <a className="sl-w" data-alert="" href={href}>
          <span className="sl-w-dots">{tel.dots}</span>
          <span className="sl-w-state">{stateHeadline(tel, t)}</span>
          <span className="sl-w-counts">{countsLine(tel, t)}</span>
          <span className="sl-w-pill">{tel.kind === "failed" ? t("Review Queue") : t("Reconnect")}</span>
        </a>
      </DeskCard>
    );
  }

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/curate/sola" />
      <a className="sl-w" href="/curate/sola">
        <span className="sl-w-dots">{tel.dots}</span>
        <span className="sl-w-state">{stateHeadline(tel, t)}</span>
        <span className="sl-w-counts">{countsLine(tel, t)}</span>
        {tel.groupLabel ? <span className="sl-w-group">{tel.groupLabel}</span> : null}
      </a>
    </DeskCard>
  );
}

export function SolaQuick({ go, useLayer, retry, toast, t }: QuickProps): ReactNode {
  const layer = useLayer((l) => l);
  const tel = useMemo(() => solaTelemetryOf(layer), [layer]);
  const [retryingId, setRetryingId] = useState("");

  const handleRetry = async (ev: SolaEvent): Promise<void> => {
    if (retryingId !== "") return;
    setRetryingId(ev.id);
    try {
      await retry(ev);
      toast(t("Resubmitted"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRetryingId("");
    }
  };

  return (
    <div className="sl-q">
      <div className="sl-q-hero" data-alert={tel.alert ? "" : undefined}>
        <div className="sl-q-top">
          <span className="sl-q-state">{stateHeadline(tel, t)}</span>
          <span className="sl-q-dots">{tel.dots}</span>
        </div>
        <span className="sl-q-meta">
          {[tel.groupLabel || t("No target group selected yet"), tel.accountLabel].filter(Boolean).join(" · ")}
        </span>
      </div>

      <div className="sl-q-stats">
        <div className="sl-q-stat">
          <span className="sl-q-stat-n">{tel.synced}</span>
          <span className="sl-q-stat-l">{t("Synced")}</span>
        </div>
        <div className="sl-q-stat">
          <span className="sl-q-stat-n">{tel.unsent}</span>
          <span className="sl-q-stat-l">{t("Unsent")}</span>
        </div>
        <div className="sl-q-stat">
          <span className="sl-q-stat-n" data-bad={tel.failed > 0 ? "" : undefined}>
            {tel.failed}
          </span>
          <span className="sl-q-stat-l">{t("Failed")}</span>
        </div>
      </div>

      {tel.failedItems.length > 0 ? (
        <div className="sl-q-list">
          {tel.failedItems.slice(0, 4).map((item) => (
            <div key={item.id} className="sl-q-row">
              <div className="sl-q-row-main">
                <span className="sl-q-row-title">{item.title}</span>
                <span className="sl-q-row-why">{item.why === "auth" ? t("Disconnected") : item.why}</span>
              </div>
              {item.event ? (
                <button
                  type="button"
                  className="sl-q-btn"
                  disabled={retryingId === item.id}
                  onClick={() => item.event && void handleRetry(item.event)}
                >
                  {t("Retry")}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="sl-q-foot">
        <button type="button" className="sl-q-btn" onClick={() => go("/embassy/channels")}>
          {t("Account Settings")}
        </button>
        <button type="button" className="sl-q-open" onClick={() => go("/curate/sola")}>
          {t("Open Social Layer ↗")}
        </button>
      </div>
    </div>
  );
}
