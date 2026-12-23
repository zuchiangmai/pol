import type { ReactNode } from "react";
import "./read.css";

export function AssistantPreview({ html, title }: { readonly html: string; readonly title: string }): ReactNode {
  return <iframe className="dm-garden-frame" sandbox="allow-scripts" referrerPolicy="no-referrer" title={title} srcDoc={html} />;
}

export function PassportGardenPreview({ sub }: { readonly sub: string }): ReactNode {
  const handle =
    String(sub || "")
      .trim()
      .replace(/^@/, "")
      .split("/")[0]
      ?.toLowerCase() ?? "";
  if (!handle) return null;
  return (
    <div className="dr-read-page dr-read-frame">
      <iframe
        className="dr-plot-frame"
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"
        referrerPolicy="no-referrer"
        title={`@${handle}`}
        src={`/@${encodeURIComponent(handle)}`}
      />
    </div>
  );
}
