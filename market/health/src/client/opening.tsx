import { domain } from "@pol/locale/words";
import { Button, ButtonLink } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { ChevronLeft } from "lucide-react";
import { Component, type ComponentType, lazy, type ReactNode, Suspense, useMemo, useState } from "react";
import { envOf, isFramed } from "./env.ts";
import type { HealthProps } from "./face.ts";
import { InAppGate } from "./gate.tsx";
import { sentToApp, staysOnWeb } from "./get-app.ts";
import "./health.css";
import { DEVICE_MODEL, deviceTitle } from "./devices/device-names.ts";
import { type ReportKind, ReportWait, reportOf } from "./devices/report-wait.tsx";
import { roomDeviceOf } from "./devices/self-flow.ts";
import { writeClip } from "./lib/clip.ts";

const t = domain("health");

const isStandaloneDisplay = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" && (navigator as { standalone?: boolean }).standalone === true);

function ReportOpening({ kind }: { readonly kind: ReportKind }): ReactNode {
  return (
    <div className="ui-root v02">
      <div className="frame health">
        <div className="h-body">
          <div className="h-page">
            <header className="h-top">
              <ButtonLink variant="ghost" className="h-back" aria-label={t("Back")} href={location.pathname.replace(/\/[^/]*$/, "") || "/"}>
                <ChevronLeft />
              </ButtonLink>
              <div className="h-top-t">
                <h1>{deviceTitle(kind)}</h1>
                <p>{DEVICE_MODEL[kind]}</p>
              </div>
              <div className="h-top-r" />
            </header>
            <ReportWait kind={kind} silent />
          </div>
        </div>
      </div>
    </div>
  );
}

export function HealthOpeningFallback({ switcher, sub = "" }: { readonly switcher?: ReactNode; readonly sub?: string }): ReactNode {
  const kind = reportOf(sub);
  if (kind) return <ReportOpening kind={kind} />;
  const switched = Boolean(switcher);
  return (
    <div className="ui-root v02">
      <div className="frame health">
        <div className="h-body">
          <div className="h-page">
            <header className="h-top" data-switch={switched ? "" : undefined}>
              <span className="h-top-sw">
                {switcher ?? (
                  <button type="button" className="home" data-home aria-label={t("Home")}>
                    <Chevron />
                  </button>
                )}
              </span>
              <div className="h-top-t">
                <h1 className={switched ? "visually-hidden" : undefined}>{t("PhysiMind")}</h1>
              </div>
            </header>
            <div className="h-hold" role="status" aria-label={t("Opening…")}>
              <p className="h-hold-t">{t("Opening…")}</p>
              <div className="h-skel" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HealthLoadFailed({ onRetry }: { readonly onRetry: () => void }): ReactNode {
  return (
    <div className="ui-root v02">
      <div className="frame health">
        <div className="h-gate">
          <p className="h-note">{t("Couldn’t open. Check your connection and try again.")}</p>
          <Button onClick={onRetry}>{t("Try Again")}</Button>
        </div>
      </div>
    </div>
  );
}

interface BoundaryProps {
  readonly onRetry: () => void;
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly failed: boolean;
}

class ChunkErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  private readonly retry = (): void => {
    this.setState({ failed: false });
    this.props.onRetry();
  };

  override render(): ReactNode {
    if (this.state.failed) return <HealthLoadFailed onRetry={this.retry} />;
    return this.props.children;
  }
}

function loadWithSingleRetry(
  loader: () => Promise<{ default: ComponentType<HealthProps> }>,
  retryDelayMs: number,
): Promise<{ default: ComponentType<HealthProps> }> {
  return loader().catch(
    () =>
      new Promise<{ default: ComponentType<HealthProps> }>((resolve, reject) => {
        setTimeout(() => {
          loader().then(resolve, reject);
        }, retryDelayMs);
      }),
  );
}

const loadDefaultHealthPage = (): Promise<{ default: ComponentType<HealthProps> }> =>
  import("./page.tsx").then((m) => ({ default: m.HealthPage }));

type HealthSlotPageProps = HealthProps & {
  readonly loader?: () => Promise<{ default: ComponentType<HealthProps> }>;
  readonly retryDelayMs?: number;
};

export function HealthSlotPage(p: HealthSlotPageProps): ReactNode {
  const { loader = loadDefaultHealthPage, retryDelayMs = 350 } = p;
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt recreates the lazy boundary after chunk errors
  const LazyPage = useMemo(() => lazy(() => loadWithSingleRetry(loader, retryDelayMs)), [attempt, loader, retryDelayMs]);
  const sub = p.sub ?? "";
  if (sub !== "app" && !roomDeviceOf(sub) && !sentToApp(sub, location.search, navigator.userAgent, staysOnWeb())) {
    const env = envOf(navigator.userAgent, { standalone: isStandaloneDisplay(), search: location.search, framed: isFramed() });
    if (env.kind === "inapp" || env.kind === "framed") {
      return (
        <div className="ui-root v02">
          <InAppGate env={env} href={location.href} leave={(url) => location.assign(url)} copy={writeClip} />
        </div>
      );
    }
  }
  const showSwitcher = !p.standalone && !isStandaloneDisplay();
  const switcher = showSwitcher
    ? p.renderFactorySlot("city.switcher", {
        title: p.t("PhysiMind"),
        picture: { app: { icon: "p-health", color: "rose" } },
        named: false,
      })
    : undefined;
  return (
    <ChunkErrorBoundary onRetry={() => setAttempt((n) => n + 1)}>
      <Suspense fallback={<HealthOpeningFallback switcher={switcher} sub={sub} />}>
        <LazyPage {...p} />
      </Suspense>
    </ChunkErrorBoundary>
  );
}
