// Shared loading skeleton and centered state card for shell and app pages.
// `PageSkeleton` stays invisible for the first 160ms via CSS animation-delay so
// fast local folds render with zero flicker, and draws structural blocks matching
// the page's geometry (workbench, gallery, reader, or standard column) instead of
// bare "正在打开…" text while `city.line` tracks host sync above.

import type { ReactNode } from "react";
import "./page-state.css";

export type SkeletonVariant = "page" | "workbench" | "gallery" | "reader";

export interface PageSkeletonProps {
  /** Geometry matching the page that will replace it once records settle. */
  readonly variant?: SkeletonVariant;
  /** Accessible label announced politely to screen readers; never drawn as visible text. */
  readonly label?: string;
}

export function PageSkeleton({ variant = "page", label }: PageSkeletonProps): ReactNode {
  let inner: ReactNode;
  if (variant === "workbench") {
    inner = (
      <>
        <aside className="ui-skel-rail" aria-hidden="true">
          <div className="ui-skel-standing">
            <i className="ui-skel-box" />
            <div className="ui-skel-lines">
              <i className="ui-skel-line w-60" />
              <i className="ui-skel-line sm w-40" />
            </div>
          </div>
          <div className="ui-skel-nav">
            <i className="ui-skel-pill" />
            <i className="ui-skel-pill" />
            <i className="ui-skel-pill" />
            <i className="ui-skel-pill" />
          </div>
        </aside>
        <div className="ui-skel-main" aria-hidden="true">
          <div className="ui-skel-head">
            <i className="ui-skel-line lg w-30" />
          </div>
          <div className="ui-skel-stats">
            <div className="ui-skel-card">
              <i className="ui-skel-line sm w-40" />
              <i className="ui-skel-line xl w-30" />
            </div>
            <div className="ui-skel-card">
              <i className="ui-skel-line sm w-40" />
              <i className="ui-skel-line xl w-30" />
            </div>
          </div>
          <div className="ui-skel-card">
            <i className="ui-skel-line w-40" />
            <i className="ui-skel-row" />
            <i className="ui-skel-row" />
            <i className="ui-skel-row" />
          </div>
        </div>
      </>
    );
  } else if (variant === "gallery") {
    inner = (
      <div className="ui-skel-grid" aria-hidden="true">
        {[0, 1, 2].map((k) => (
          <div key={k} className="ui-skel-vitrine">
            <i className="ui-skel-stage" />
            <div className="ui-skel-plaque">
              <i className="ui-skel-dot" />
              <i className="ui-skel-line w-50" />
            </div>
          </div>
        ))}
      </div>
    );
  } else if (variant === "reader") {
    inner = (
      <>
        <i className="ui-skel-line xl w-50" aria-hidden="true" />
        <i className="ui-skel-line w-85" aria-hidden="true" />
        <i className="ui-skel-line w-75" aria-hidden="true" />
        <i className="ui-skel-line w-60" aria-hidden="true" />
      </>
    );
  } else {
    inner = (
      <>
        <div className="ui-skel-card" aria-hidden="true">
          <i className="ui-skel-line lg w-40" />
          <i className="ui-skel-line w-85" />
          <i className="ui-skel-line w-60" />
        </div>
        <div className="ui-skel-card" aria-hidden="true">
          <i className="ui-skel-row" />
          <i className="ui-skel-row" />
        </div>
      </>
    );
  }

  return (
    <div className={`ui-skel ui-skel-${variant}`} role="status" aria-busy="true" {...(label === undefined ? {} : { "aria-label": label })}>
      {inner}
    </div>
  );
}

export interface EmptyStateProps {
  /** Optional emblem or icon shown above the title. */
  readonly icon?: ReactNode;
  /** Main statement (e.g. role requirement or missing-app status). */
  readonly title: string;
  /** Optional supporting explanation. */
  readonly description?: ReactNode;
  /** Primary action button(s) such as returning to the desktop or opening the workshop. */
  readonly action?: ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps): ReactNode {
  return (
    <div className="ui-empty-wrap">
      <div className="ui-empty-card">
        {icon ? <div className="ui-empty-ico">{icon}</div> : null}
        <p className="ui-empty-title">{title}</p>
        {description ? <div className="ui-empty-desc">{description}</div> : null}
        {action ? <div className="ui-empty-acts acts">{action}</div> : null}
      </div>
    </div>
  );
}
