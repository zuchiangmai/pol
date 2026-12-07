import type { EntryProps } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PersonAvatar } from "@pol/ui-kit/figures";
import { type ReactNode, useMemo, useState } from "react";
import { type GardenCardFace, notebookBlocks, pageExcerpt, pageTitle, recentFaces, recentPages, shownPages } from "./card.tsx";

type QuickProps = EntryProps<"desk.quick", GardenCardFace, never, "garden">;

export function GardenPagesQuick({ choice, go, useGarden, useNow, useFile, t }: QuickProps): ReactNode {
  const exhibits = useGarden((g) => g.exhibits);
  const now = useNow((n) => n);
  const pages = useMemo(() => recentPages(shownPages(exhibits, choice), 6), [exhibits, choice]);
  const [idx, setIdx] = useState(0);
  const cur = pages[Math.min(idx, Math.max(0, pages.length - 1))];
  const blocks = useMemo(() => (cur ? notebookBlocks(cur) : []), [cur]);

  if (!cur) {
    return (
      <div className="gd-quick">
        <p className="gd-q-empty">{t("No pages yet")}</p>
        <div className="gd-q-actions">
          <button type="button" className="gd-q-btn" data-variant="primary" onClick={() => go("/garden")}>
            {t("Open Garden")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="gd-quick">
      {pages.length > 1 ? (
        <div className="gd-q-tabs">
          {pages.map((ex, i) => (
            <button
              key={ex.owner}
              type="button"
              className="gd-q-tab"
              aria-pressed={i === Math.min(idx, pages.length - 1)}
              onClick={() => setIdx(i)}
            >
              {`@${ex.handle} · ${pageTitle(ex)}`}
            </button>
          ))}
        </div>
      ) : null}

      <article className="gd-q-paper">
        <div className="gd-q-author">
          <div className="gd-q-author-info">
            <span className="gd-q-av">
              <PersonAvatar did={cur.owner} avatar={cur.avatar} useFile={useFile} size={32} />
            </span>
            <div className="gd-q-author-text">
              <b className="gd-q-author-name" dir="auto">
                {cur.name}
              </b>
              <span className="gd-q-author-meta">
                {`/@${cur.handle} · ${t("Updated {ago}", { ago: fmt.ago(Math.min(cur.at, now), now) })}`}
              </span>
            </div>
          </div>
          <button type="button" className="gd-q-btn" data-variant="primary" onClick={() => go(`/@${cur.handle}`)}>
            {t("Open Page ↗")}
          </button>
        </div>

        <h3 className="gd-q-title" dir="auto">
          {pageTitle(cur)}
        </h3>

        {blocks.length > 0 ? (
          <div className="gd-q-prose">
            {blocks.map((entry) =>
              entry.kind === "heading" ? (
                <h4 key={entry.id} className="gd-q-h4" dir="auto">
                  {entry.text}
                </h4>
              ) : entry.kind === "quote" ? (
                <blockquote key={entry.id} className="gd-q-quote" dir="auto">
                  {entry.text}
                </blockquote>
              ) : entry.kind === "item" ? (
                <p key={entry.id} className="gd-q-li" dir="auto">
                  {`• ${entry.text}`}
                </p>
              ) : (
                <p key={entry.id} className="gd-q-p" dir="auto">
                  {entry.text}
                </p>
              ),
            )}
          </div>
        ) : (
          <p className="gd-q-empty">{t("Nothing in this garden yet")}</p>
        )}
      </article>

      <div className="gd-q-actions">
        <button type="button" className="gd-q-btn" data-variant="soft" onClick={() => go("/garden")}>
          {t("Open Garden")}
        </button>
      </div>
    </div>
  );
}

export function GardenFacesQuick({ go, useGarden, useNow, useFile, t }: QuickProps): ReactNode {
  const exhibits = useGarden((g) => g.exhibits);
  const now = useNow((n) => n);
  const { list } = useMemo(() => recentFaces(exhibits, now), [exhibits, now]);

  return (
    <div className="gd-quick">
      {list.length > 0 ? (
        <div className="gd-q-faces">
          {list.slice(0, 10).map((ex) => {
            const bio = ex.bio.trim() || pageExcerpt(ex);
            return (
              <div key={ex.owner} className="gd-q-face-row">
                <span className="gd-q-av">
                  <PersonAvatar did={ex.owner} avatar={ex.avatar} useFile={useFile} size={34} />
                </span>
                <div className="gd-q-face-main">
                  <b className="gd-q-face-name" dir="auto">
                    {ex.name}
                  </b>
                  {bio ? (
                    <span className="gd-q-face-bio" dir="auto">
                      {bio}
                    </span>
                  ) : null}
                </div>
                <button type="button" className="gd-q-handle-btn" onClick={() => go(`/@${ex.handle}`)}>
                  {`/@${ex.handle}`}
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="gd-q-empty">{t("No pages yet")}</p>
      )}

      <div className="gd-q-actions">
        <button type="button" className="gd-q-btn" data-variant="primary" onClick={() => go("/garden")}>
          {t("Open Garden")}
        </button>
      </div>
    </div>
  );
}
