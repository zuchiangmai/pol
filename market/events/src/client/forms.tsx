import {
  type ContactAnswer,
  defaultEventFeedbackDef,
  defaultHostApplyDef,
  type FoldedFormEntry,
  isAccountHost,
  isStandIn,
} from "@pol/app-kit";
import { shortName } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { FormRenderer } from "@pol/ui-kit/form-renderer";
import type { ReactNode } from "react";
import type { PageProps } from "./event.tsx";
import type { Kit, T } from "./kit.ts";
import { faceName, facesOf, type Run, SpeakerLine, speakersOf } from "./parts.tsx";

const REVIEW_LABEL = (t: T, status: FoldedFormEntry["status"]): { text: string; tone: string } => {
  if (status === "ok") return { text: t("Approved"), tone: "ok" };
  if (status === "no") return { text: t("Declined"), tone: "bad" };
  return { text: t("Pending review"), tone: "wait" };
};

const formatContact = (val: unknown): string => {
  if (typeof val !== "object" || val === null) return "";
  const c = val as Partial<ContactAnswer>;
  if (!c.value) return "";
  return c.channel ? `${c.channel} · ${c.value}` : c.value;
};

export function FeedbackPage({ k, e }: PageProps): ReactNode {
  const { t } = k;
  const baseDef = defaultEventFeedbackDef(e.id, e.title || t("No name"));
  const storedDef = k.forms.defs.get(baseDef.id);
  const resolvedDef = storedDef ? { ...storedDef, title: e.title || storedDef.title } : baseDef;
  const effectiveDef = k.closed !== undefined || e.archived ? { ...resolvedDef, open: false } : resolvedDef;
  const existing = k.me ? k.forms.entries.find((x) => x.scope === "event-feedback" && x.target === e.id && x.by === k.me) : undefined;

  const speakers = speakersOf(e);
  const hostNames = e.src
    ? facesOf(e).map((f) => ({ name: faceName(k, f) }))
    : (e.hosts.length ? e.hosts : [e.host]).map((h) => ({
        name: isAccountHost(h) && !isStandIn(h) ? k.nameOf(h) : shortName(h),
      }));

  const closedNotice =
    k.closed !== undefined
      ? t("This city has closed; event feedback can no longer be submitted.")
      : e.archived
        ? t("This event came from V0.2 and does not accept feedback here.")
        : undefined;

  return (
    <section className="ev-form-page">
      <div className="ev-form-card">
        <header className="ev-form-head">
          <p className="ev-form-kicker">{t("Post-Event Feedback")}</p>
          <h2 className="ev-form-title">{e.title || t("No name")}</h2>
          <div className="ev-form-meta">
            {speakers.length ? (
              <SpeakerLine k={k} people={speakers} />
            ) : (
              <>
                <span>{t("Hosts")}</span>
                <span className="ev-form-hosts">{hostNames.map((h) => h.name).join(" · ")}</span>
              </>
            )}
            {e.place ? <span> · {e.place}</span> : null}
          </div>
          {existing ? (
            <div className="ev-form-status">
              <span className="ev-tag ok">{t("Feedback submitted")}</span>
              {existing.pending ? <span className="unsent">{t("Not sent yet")}</span> : null}
            </div>
          ) : null}
        </header>

        <FormRenderer
          def={effectiveDef}
          initial={existing?.answers}
          hideHeader
          t={t}
          closedText={closedNotice}
          submitLabel={existing ? t("Update Feedback") : t("Submit Feedback")}
          onSubmit={async (answers) => {
            await k.a.submitForm({ def: resolvedDef, answers });
            k.toast(existing ? t("Your feedback was updated.") : t("Thank you! Your feedback was submitted."));
          }}
        />
      </div>
    </section>
  );
}

export function HostApplyPage({ k }: { readonly k: Kit; readonly run: Run }): ReactNode {
  const { t } = k;
  const cityId = k.city?.id ?? "";
  const baseDef = defaultHostApplyDef(cityId);
  const resolvedDef = (cityId ? k.forms.defs.get(baseDef.id) : undefined) ?? baseDef;
  const effectiveDef = k.closed !== undefined ? { ...resolvedDef, open: false } : resolvedDef;
  const mine = k.me ? k.forms.entries.filter((x) => x.scope === "host-apply" && x.by === k.me) : [];

  return (
    <section className="ev-form-page">
      <div className="ev-form-card">
        <header className="ev-form-head">
          <p className="ev-form-kicker">{k.city?.name ?? t("Community Events")}</p>
          <h2 className="ev-form-title">{t("Host an Event")}</h2>
          <p className="ev-form-desc">{t("Share your contact details and event idea. A curator will get in touch after reviewing it.")}</p>
        </header>

        <FormRenderer
          def={effectiveDef}
          hideHeader
          t={t}
          closedText={k.closed !== undefined ? t("This city has closed and is no longer accepting applications.") : undefined}
          submitLabel={t("Submit Application")}
          onSubmit={async (answers) => {
            await k.a.submitForm({ def: resolvedDef, answers });
            k.toast(t("Application submitted. The curation team will contact you soon."));
          }}
        />
      </div>

      {mine.length > 0 ? (
        <section className="ev-form-card">
          <h2 className="ev-form-sub">{t("My Applications")}</h2>
          <ul className="ev-form-list">
            {mine.map((item) => {
              const badge = REVIEW_LABEL(t, item.status);
              const contactText = formatContact(item.answers.contact);
              const topic = typeof item.answers.topic === "string" ? item.answers.topic : "";
              const name = typeof item.answers.name === "string" ? item.answers.name : "";
              return (
                <li key={item.id} className="ev-form-entry">
                  <div className="ev-form-entry-top">
                    <b>{topic || name || t("Host an Event")}</b>
                    <div className="ev-form-status">
                      <span className={`ev-tag ${badge.tone}`}>{badge.text}</span>
                      {item.pending ? <span className="unsent">{t("Not sent yet")}</span> : null}
                    </div>
                  </div>
                  <p className="ev-form-entry-meta">{[name, contactText, fmt.dateTime(item.at)].filter(Boolean).join(" · ")}</p>
                  {item.note ? (
                    <p className="ev-form-entry-note">
                      <span>{t("Note")}</span>
                      <span dir="auto">{item.note}</span>
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
