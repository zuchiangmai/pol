import type { ComponentPropsWithoutRef, ReactNode } from "react";
import "./generative.css";

export {
  GeneratedField,
  type GeneratedFieldSpec,
  type GeneratedOption,
  type GeneratedValue,
  generatedFieldValid,
  SecretControl,
} from "./generated-field.tsx";

export type GeneratedKind = "authorization" | "secret_input" | "handoff" | "form" | "approval" | "inputs" | "receipt";
export type GeneratedState = "pending" | "working" | "ready" | "cancelled" | "expired" | "failed";

type Surface = {
  readonly kind: GeneratedKind;
  readonly state?: GeneratedState;
  readonly children: ReactNode;
};

export function GeneratedCard({
  kind,
  state = "pending",
  className = "",
  children,
  ...rest
}: Surface & ComponentPropsWithoutRef<"section">) {
  return (
    <section className={`ui-generated ${className}`} data-generated={kind} data-state={state} aria-busy={state === "working"} {...rest}>
      {children}
    </section>
  );
}

export function GeneratedForm({
  kind,
  state = "pending",
  className = "",
  children,
  ...rest
}: Surface & Omit<ComponentPropsWithoutRef<"form">, "action" | "method" | "target">) {
  return (
    <form className={`ui-generated ${className}`} data-generated={kind} data-state={state} aria-busy={state === "working"} {...rest}>
      {children}
    </form>
  );
}

interface ConnectionProps {
  readonly title: string;
  readonly status: string;
  readonly icon?: ReactNode;
  readonly peer?: ReactNode;
  readonly state: GeneratedState;
  readonly children?: ReactNode;
}

export function ConnectionControl({ title, status, icon, peer, state, children }: ConnectionProps) {
  return (
    <div className="ui-connection" data-state={state}>
      <div className="ui-connection-info">
        {peer ? (
          <span className="ui-connection-peer" aria-hidden="true">
            {peer}
          </span>
        ) : null}
        {icon ? (
          <span className="ui-connection-icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <div className="ui-connection-copy">
          <strong dir="auto">{title}</strong>
          <span role="status" dir="auto">
            {status}
          </span>
        </div>
      </div>
      {children ? <div className="ui-connection-actions">{children}</div> : null}
    </div>
  );
}

export function GeneratedActions({ children, className = "" }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={`ui-gen-actions ${className}`}>{children}</div>;
}

export function GeneratedReceipt({
  children,
  className = "",
  state = "ready",
  ...rest
}: ComponentPropsWithoutRef<"div"> & { readonly state?: GeneratedState }) {
  return (
    <div role="status" className={`ui-generated-receipt ${className}`} data-generated="receipt" data-state={state} {...rest}>
      {children}
    </div>
  );
}

export { applySurface, POL_CATALOG, readActivity, reportActivity, type SurfaceModel, surfaceAction } from "@pol/app-kit";
export { GeneratedDateRange, GeneratedQuestionnaire } from "./generated-controls.tsx";
export { type GeneratedFile, GeneratedFilePicker } from "./generated-file.tsx";
export { GeneratedPeoplePicker } from "./generated-people.tsx";
export { GeneratedPlacePicker, type PlaceOption, placeUnavailable } from "./generated-place.tsx";
export { GeneratedQuestions, type QuestionDraft } from "./generated-questions.tsx";
export { GeneratedAgenda, GeneratedSchedule, scheduleZone, validAgenda, wholeDays } from "./generated-schedule.tsx";
export { GeneratedSurface } from "./generated-surface.tsx";
