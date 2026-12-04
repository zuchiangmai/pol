import { backTitle, clockOf } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useState } from "react";
import type { NotesProps } from "./face.ts";
import type { NoteRow } from "./notes.ts";
import "@pol/ui-kit/kiln.css";
import "./notes.css";

type T = NotesProps["t"];

export function NotesPage(props: NotesProps): ReactNode {
  const { useNotes, usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  const by = useNotes((n) => n.by);
  const backLabel = usePanelInfo((info) => backTitle(info));
  if (by === undefined) return <Away go={go} />;
  const title = words.log("Log");
  const plain = <PageBar title={title} picture={<Picture art="stele" />} back={{ label: backLabel, go: back }} />;
  return (
    <ShellPage
      bar={renderFactorySlot("city.bar", { title, picture: { art: "stele" } }, { fallback: plain }) ?? plain}
      line={renderFactorySlot("city.line", {})}
    >
      <Compose {...props} />
      <h2>{t("Written by You")}</h2>
      <List {...props} />
    </ShellPage>
  );
}

function Away({ go }: Pick<NotesProps, "go">): ReactNode {
  useEffect(() => go("/"), [go]);
  return null;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Compose({ useStore, actions, write, t }: Pick<NotesProps, "useStore" | "actions" | "write" | "t">): ReactNode {
  const draft = useStore((s) => s.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (): Promise<void> => {
    setBusy(true);
    try {
      if (await write(draft)) actions.sent();
      setError("");
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2>{t("Write a Note")}</h2>
      <textarea
        rows={3}
        dir="auto"
        placeholder={t("Write something")}
        aria-label={t("Write a Note")}
        value={draft}
        onChange={(e) => actions.type(e.target.value)}
      />
      <div className="acts">
        <button type="button" className="btn primary" disabled={busy} onClick={send}>
          {t("Send")}
        </button>
      </div>
      <p className="muted">{error}</p>
    </>
  );
}

function List({ useNotes, words, t }: Pick<NotesProps, "useNotes" | "words" | "t">): ReactNode {
  const ready = useNotes((n) => n.ready);
  const list = useNotes((n) => n.list);
  if (list.length > 0) {
    return (
      <ul className="records">
        {list.map((note) => (
          <Note key={note.key} note={note} t={t} />
        ))}
      </ul>
    );
  }
  return ready ? <p className="muted">{words.log("No records yet")}</p> : null;
}

function Note({ note, t }: { readonly note: NoteRow; readonly t: T }): ReactNode {
  return (
    <li>
      <div dir="auto">{note.text ?? t("(No text)")}</div>
      <div className="muted meta">
        <span>{clockOf(note.at, Date.now())}</span>
        {note.unkept ? <span className="unkept">{t("Rejected")}</span> : <Unsent pending={note.pending} />}
      </div>
    </li>
  );
}
