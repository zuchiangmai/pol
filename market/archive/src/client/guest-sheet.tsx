import type { ReactNode } from "react";
import { type AddApi, AddSheet } from "./add.tsx";
import type { GuestActions } from "./guest-actions.ts";
import type { T } from "./store.ts";

interface GuestSheetProps {
  readonly event: string;
  readonly title: string;
  readonly submit: GuestActions["submit"];
  readonly preview: AddApi["preview"];
  readonly unpreview: AddApi["unpreview"];
  readonly onClose: () => void;
  readonly onAdded?: (n: number) => void;
  readonly t: T;
}

export function guestAddApi({
  event,
  title,
  submit,
  preview,
  unpreview,
}: Pick<GuestSheetProps, "event" | "title" | "submit" | "preview" | "unpreview">): AddApi {
  return {
    guest: true,
    dests: () => [{ id: event, kind: "event", title, files: true, open: true }],
    have: () => [],
    card: async () => null,
    addItem: (_, item) => submit(event, item),
    me: "",
    people: () => [],
    preview,
    unpreview,
  };
}

export function GuestSheet(props: GuestSheetProps): ReactNode {
  const { event, onClose, onAdded, t } = props;
  return (
    <AddSheet locked dest={event} api={guestAddApi(props)} onClose={onClose} {...(onAdded ? { onAdded } : {})} onSee={onClose} t={t} />
  );
}
