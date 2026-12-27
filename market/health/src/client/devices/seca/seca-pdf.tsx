import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BodyScan } from "../../lib/health/db/lab-results.ts";
import { PDF_KEPT_MS, type SecaPdf } from "./seca-self-flow.ts";

const t = domain("health");

export type PdfFor = (device: string, at: number) => Promise<SecaPdf>;

type Seen = { key: string } & ({ url: string } | { why: "none" | "failed" });

export function SecaPdfLink({ scan, pdfFor }: { scan: BodyScan; pdfFor: PdfFor }) {
  const { device, start_ms: at } = scan;
  const key = `${device}|${at}`;
  const [seen, setSeen] = useState<Seen | null>(null);
  const [tries, setTries] = useState(0);
  const held = useRef<{ key: string; url: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new scan object means the database changed, tries is the retry button
  useEffect(() => {
    if (held.current?.key === key) return setSeen(held.current);
    let live = true;
    void pdfFor(device, at).then((r) => {
      if (!live) return;
      if (r.got !== "file") return setSeen({ key, why: r.got });
      if (held.current) URL.revokeObjectURL(held.current.url);
      held.current = { key, url: URL.createObjectURL(r.file) };
      setSeen(held.current);
    });
    return () => {
      live = false;
    };
  }, [scan, pdfFor, tries]);
  useEffect(
    () => () => {
      if (held.current) URL.revokeObjectURL(held.current.url);
      held.current = null;
    },
    [],
  );
  if (seen?.key !== key) return null;
  if ("url" in seen)
    return (
      <a className="h-sec-pdf" href={seen.url} target="_blank" rel="noopener">
        <FileText aria-hidden="true" />
        {t("PDF report")}
      </a>
    );
  if (seen.why === "failed")
    return (
      <div className="h-sec-nopdf" role="status">
        <p className="h-note">{t("The PDF report didn’t download.")}</p>
        <Button
          variant="secondary"
          onClick={() => {
            setSeen(null);
            setTries((n) => n + 1);
          }}
        >
          {t("Try Again")}
        </Button>
      </div>
    );
  return Date.now() < at + PDF_KEPT_MS ? (
    <p className="h-note">
      {t("If you took this test in another browser, open this page there before {date} to save the PDF report.", {
        date: fmt.date(at + PDF_KEPT_MS, "short"),
      })}
    </p>
  ) : null;
}
