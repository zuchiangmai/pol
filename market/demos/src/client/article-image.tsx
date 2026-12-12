import { type ReactNode, useState } from "react";
import type { DemosBlobItem } from "../model.ts";
import type { DemosProps } from "./shared.ts";

export function ArticleImage({
  blob,
  className,
  alt,
  useFile,
}: {
  readonly blob: DemosBlobItem;
  readonly className: string;
  readonly alt: string;
  readonly useFile: DemosProps["useFile"];
}): ReactNode {
  const src = useFile(blob.cid, blob.mime.startsWith("image/") ? blob.mime : "image/png");
  const [failed, setFailed] = useState<string>();
  if (!src || failed === src) {
    return (
      <svg className={className} role="img" aria-label={alt} viewBox="0 0 320 180" fill="none" stroke="currentColor">
        <rect x="144" y="78" width="32" height="24" rx="3" />
        <circle cx="153" cy="85" r="2" />
        <path d="M145 98l8-7 5 4 8-8 9 9" />
      </svg>
    );
  }
  return <img className={className} src={src} alt={alt} loading="lazy" onError={() => setFailed(src)} />;
}
