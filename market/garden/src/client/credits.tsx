import { classifyCreatorRole } from "@pol/app-kit";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { PublicCredits } from "../model.ts";
import type { T } from "./store.ts";

type CreditPage = PublicCredits & { readonly nextCursor: string | null };
type CreditRow = CreditPage["items"][number];

function entryKindLabel(entry: CreditRow, t: T): string {
  if (entry.workKind === "recap") return t("Recap");
  if (entry.workKind === "article") return t("Article");
  if (entry.workKind === "replay") return t("Replay");
  if (entry.kind === "article") return entry.event ? t("Recap") : t("Article");
  return "";
}

function entryRoleLabel(entry: CreditRow, owner: string, t: T): string {
  const match = entry.creator?.find((c) => c.did === owner);
  if (!match) return "";
  const raw = match.roleName?.trim();
  if (!raw) {
    if (entry.workKind === "recap" || (entry.kind === "article" && entry.event)) return t("Speaker");
    if (entry.workKind === "article" || entry.kind === "article") return t("Author");
    return "";
  }
  const role = classifyCreatorRole(raw, "other");
  if (role === "speaker") return t("Speaker");
  if (role === "editor") return t("Editor");
  if (role === "author") return t("Author");
  return raw;
}
export type LoadCredits = (args: { readonly target: string; readonly limit: number; readonly cursor?: string }) => Promise<CreditPage>;

const PAGE_SIZE = 8;
interface Result {
  readonly key: string;
  readonly page: CreditPage | null;
  readonly loading?: boolean;
}

export function usePublicCredits(target: string, revision: number, load?: LoadCredits) {
  const [result, setResult] = useState<Result>();
  const key = `${target}\0${revision}`;
  useEffect(() => {
    if (!load || !target) return;
    let current = true;
    load({ target, limit: PAGE_SIZE }).then(
      (page) => {
        if (current) setResult({ key, page });
      },
      () => {
        if (current) setResult({ key, page: null });
      },
    );
    return () => {
      current = false;
    };
  }, [key, load, target]);
  const page = !load || !target ? null : result?.key === key ? result.page : undefined;
  const more = async () => {
    if (!load || !page?.nextCursor || result?.loading) return;
    const loading = { key, page, loading: true };
    setResult(loading);
    try {
      const next = await load({ target, limit: PAGE_SIZE, cursor: page.nextCursor });
      setResult((active) =>
        active === loading && next.owner === page.owner ? { key, page: { ...next, items: [...page.items, ...next.items] } } : active,
      );
    } catch {
      setResult((active) => (active === loading ? { key, page } : active));
    }
  };
  return { page, more, busy: result?.loading };
}

export function Credits({
  page,
  more,
  busy,
  go,
  t,
}: {
  readonly page: CreditPage;
  readonly more: () => Promise<void>;
  readonly busy: boolean | undefined;
  readonly go: ((href: string) => void) | undefined;
  readonly t: T;
}): ReactNode {
  const groups = [
    { role: "creator", title: t("Works") },
    { role: "performer", title: t("Talks") },
    { role: "related", title: t("Related posts") },
  ];
  return (
    <div className="dr-credits">
      {groups.map(({ role, title }) => {
        const items = page.items.filter((row) => row.role === role);
        if (items.length === 0) return null;
        return (
          <section key={role} aria-label={title}>
            <h2>{title}</h2>
            <ul>
              {items.map((entry) => {
                const kindLabel = entryKindLabel(entry, t);
                const roleLabel = entryRoleLabel(entry, page.owner, t);
                return (
                  <li key={entry.id}>
                    <a
                      href={entry.href}
                      onClick={(e) => {
                        if (!go || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        go(entry.href);
                      }}
                    >
                      <span>
                        {entry.name}
                        {kindLabel ? ` · ${kindLabel}` : ""}
                        {roleLabel ? ` · ${roleLabel}` : ""}
                        {entry.lang ? ` · ${entry.lang}` : ""}
                      </span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </a>
                    {entry.url ? (
                      <a className="dr-credit-post" href={entry.url} target="_blank" rel="noopener noreferrer">
                        {t("View post")}
                        <ArrowUpRight size={15} aria-hidden="true" />
                      </a>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {page.nextCursor ? (
        <button type="button" disabled={busy} onClick={more}>
          {t("Show more")}
        </button>
      ) : null}
    </div>
  );
}
