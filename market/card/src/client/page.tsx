import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import type { ReactNode } from "react";
import type { CardPageProps } from "./face.ts";
import { PersonCardBody, PersonCardEditSheet } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./card.css";

/** Standalone `/card` page for viewing and editing one's own Namecard from onboarding or Workshop. */
export function CardPage({
  useCards,
  useNames,
  useApps,
  useFile,
  useStore,
  actions,
  saveCard,
  copyText,
  readAvatar,
  renderFactorySlot,
  toast,
  go,
  up,
  t,
}: CardPageProps): ReactNode {
  const snap = useCards((s) => s);
  const names = useNames((n) => n);
  const editing = useStore((s) => s.editing);
  const title = useApps((apps) => apps.find((a) => a.name === "card")?.title ?? t("Card"));

  const fallbackBar = (
    <PageBar
      title={title}
      picture={<Picture art="symbolon" title={title} />}
      back={{ label: t("Back"), go: () => (up ? up("/") : go("/")) }}
    />
  );
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "symbolon" }, goBack: true }, { fallback: fallbackBar });
  const line = renderFactorySlot("city.line", {});

  return (
    <div className="frame cd-frame">
      {bar}
      {line}
      <div className="cd-page">
        <header className="cd-page-head">
          <p className="cd-page-lead">
            {t(
              "Your public card in this city. When people tap your name on events or speaker lists, they see your bio and contact channels right there.",
            )}
          </p>
        </header>

        {snap.me === "" ? (
          <div className="cd-surface cd-signin-box">
            <p className="cd-empty">{t("Sign in to set up your display name, bio, and contact channels in this city.")}</p>
            <button type="button" className="btn primary" onClick={() => go("/receive")}>
              {t("Sign In")}
            </button>
          </div>
        ) : (
          <div className="cd-surface">
            <PersonCardBody
              did={snap.me}
              snap={snap}
              names={names}
              useFile={useFile}
              copyText={copyText}
              toast={toast}
              go={go}
              onEdit={!snap.closed ? () => actions.setEditing(true) : undefined}
              t={t}
            />
          </div>
        )}

        <PersonCardEditSheet
          open={editing}
          onOpenChange={(next) => actions.setEditing(next)}
          snap={snap}
          names={names}
          useFile={useFile}
          saveCard={saveCard}
          readAvatar={readAvatar}
          toast={toast}
          t={t}
        />
      </div>
    </div>
  );
}
