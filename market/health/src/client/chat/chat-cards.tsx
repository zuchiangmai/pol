import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronDown, ChevronRight, CircleCheck, CircleMinus, FileText, LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { MetricTerm } from "../names.ts";
import { MetricName } from "../parts.tsx";
import { keyed, type Of } from "./chat-blocks.ts";
import { cardRows } from "./chat-report.ts";
import type { ReportTerms } from "./report-terms.ts";

const t = domain("health");

export function Decide({
  ask,
  yes,
  no,
  busy,
  onYes,
  onNo,
}: {
  ask: string;
  yes: string;
  no: string;
  busy: boolean;
  onYes: () => Promise<void>;
  onNo: () => Promise<void>;
}) {
  const [doing, setDoing] = useState<"yes" | "no" | null>(null);
  const run = (which: "yes" | "no", f: () => Promise<void>) => {
    setDoing(which);
    void f().finally(() => setDoing(null));
  };
  return (
    <div className="h-decide">
      <p>{ask}</p>
      <div className="h-decide-b">
        <Button variant="primary" disabled={busy || !!doing} onClick={() => run("yes", onYes)}>
          {doing === "yes" ? <LoaderCircle className="h-turn" aria-hidden="true" /> : null}
          {yes}
        </Button>
        <Button variant="ghost" disabled={busy || !!doing} onClick={() => run("no", onNo)}>
          {no}
        </Button>
      </div>
    </div>
  );
}

export function Settled({ ok, text, action }: { ok: boolean; text: string; action?: ReactNode }) {
  return (
    <p className="h-settled" data-ok={ok ? "" : undefined}>
      {ok ? <CircleCheck aria-hidden="true" /> : <CircleMinus aria-hidden="true" />}
      <span>{text}</span>
      {action}
    </p>
  );
}

export function SavedCard({
  listed,
  text,
  open,
  review,
}: {
  listed: boolean;
  text: string;
  open: () => void;
  review?: (() => void) | undefined;
}) {
  const id = useId();
  return (
    <section className="h-saved" aria-labelledby={id}>
      <h3 id={id} className="h-saved-t">
        <CircleCheck aria-hidden="true" />
        {listed ? t("Saved to your records") : t("Saved for review")}
      </h3>
      <p className="h-saved-at">
        <span>{t("Where it is")}</span>
        <b>{t("Dashboard")}</b>
        <ChevronRight aria-hidden="true" />
        {listed ? (
          <>
            <b>{t("Lab Tests")}</b>
            <ChevronRight aria-hidden="true" />
            <b>{t("Latest lab report uploaded")}</b>
          </>
        ) : (
          <b>{t("To review")}</b>
        )}
      </p>
      <p className="h-saved-b">{text}</p>
      <div className="h-saved-go">
        {listed ? <Button onClick={open}>{t("View this report")}</Button> : null}
        {review ? (
          listed ? (
            <Button variant="ghost" onClick={review}>
              {t("Review and confirm")}
            </Button>
          ) : (
            <Button onClick={review}>{t("Review and confirm")}</Button>
          )
        ) : null}
      </div>
    </section>
  );
}

const flagWord = (f: string | undefined): string | null => (f === "H" ? t("High") : f === "L" ? t("Low") : f ? f : null);

function RowName({ term, printed, copy }: { term: MetricTerm | null | undefined; printed: string; copy: (line: string) => void }) {
  return term ? <MetricName term={term} copy={copy} /> : <>{printed}</>;
}

export function ReportCard({ block, names, copy }: { block: Of<"report">; names: ReportTerms; copy: (line: string) => void }) {
  const [all, setAll] = useState(false);
  const rows = cardRows(block.got);
  const [terms, setTerms] = useState<readonly (MetricTerm | null)[]>([]);
  useEffect(() => {
    if (block.kept) return;
    let live = true;
    names(cardRows(block.got)).then(
      (n) => live && setTerms(n),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [block, names]);
  const LIMIT = 5;
  const shown = all ? rows : rows.slice(0, LIMIT);
  const count = block.kept?.items ?? rows.length;
  const high = block.kept?.flagged ?? rows.filter((r) => r.flag).length;
  const check = rows.filter((r) => r.unverified).length;
  const d = block.got.day;
  return (
    <section className="h-rep" aria-label={t("Test report")}>
      <header className="h-rep-h">
        <span className="h-rep-ico">
          <FileText aria-hidden="true" />
        </span>
        <span>
          <strong>{block.name}</strong>
          <small>
            {d ? fmt.date(new Date(d.y, d.m - 1, d.d).getTime(), "long") : t("No date found")}
            {" · "}
            {t("{n} results", { n: count })}
          </small>
        </span>
      </header>
      {high || check || (block.scan && !block.kept) ? (
        <p className="h-rep-tags">
          {high ? <span data-k="flag">{t("{n} out of range", { n: high })}</span> : null}
          {check ? <span data-k="check">{t("{n} to check against the original", { n: check })}</span> : null}
          {block.scan && !block.kept ? <span data-k="check">{t("Read from a photo or scan; check it against the original")}</span> : null}
        </p>
      ) : null}
      {block.kept ? null : (
        <ul className="h-rep-rows">
          {keyed(shown).map(([k, r], i) => (
            <li key={k} data-flag={r.flag ? "" : undefined} data-check={r.unverified ? "" : undefined}>
              <span className="h-rep-n">
                <RowName term={terms[i]} printed={r.name} copy={copy} />
              </span>
              <span className="h-rep-v">
                {r.cmp ?? ""}
                {typeof r.v === "number" ? fmt.number(r.v, { maximumFractionDigits: 4 }) : r.v}
                {r.unit ? <small>{r.unit}</small> : null}
              </span>
              {flagWord(r.flag) ? <span className="h-rep-f">{flagWord(r.flag)}</span> : null}
              {r.ref ? <small className="h-rep-ref">{t("Range {ref}", { ref: r.ref })}</small> : null}
              {r.unverified ? (
                <small className="h-rep-chk">{t("This result wasn't found in the report's text. Check it against the original.")}</small>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {rows.length > LIMIT ? (
        <button type="button" className="h-rep-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? t("Show Less") : t("Show all {n}", { n: rows.length })}
          <ChevronDown aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}

export function RecordsCard({ block }: { block: Of<"records"> }) {
  return (
    <section className="h-rep" aria-label={t("Values to record")}>
      <ul className="h-rep-rows">
        {keyed(block.items).map(([k, x]) => (
          <li key={k}>
            <span className="h-rep-n">{x.name}</span>
            <span className="h-rep-v">
              {fmt.number(x.value, { maximumFractionDigits: 4 })}
              {x.unit ? <small>{x.unit}</small> : null}
            </span>
            <small className="h-rep-ref">
              {fmt.dateTime(x.at.ms, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}
