// 日志 (/notes): the notes the person signs to the city, under the shell's
// bar. A box to write one, and below it every note of theirs this device
// holds, newest first: each with its time, and a word when it is on its way
// (未发送 with no way to the city, 正在发送 with one) or the city would not
// keep it (被拒绝). Someone who has written nothing sees that, not an empty
// heading. With no identity on this device there is no page: it goes to the
// desktop, as the hand-drawn page did.
//
// Every component here is given props and nothing else: the notes as a hook
// (useNotes), the action that writes one, the words typed so far as the
// store's (useStore, actions), the layout's way back, and the words.

import { backTitle, clockOf } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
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
  const title = words.log("日志");
  const plain = <PageBar title={title} picture={<Picture art="stele" />} back={{ label: backLabel, go: back }} />;
  return (
    <ShellPage
      bar={renderFactorySlot("city.bar", { title, picture: { art: "stele" }, goBack: true }, { fallback: plain }) ?? plain}
      line={renderFactorySlot("city.line", {})}
    >
      <Compose {...props} />
      <h2>{t("我写的")}</h2>
      <List {...props} />
    </ShellPage>
  );
}

/** No identity here: the desktop, where there are the ways in. */
function Away({ go }: Pick<NotesProps, "go">): ReactNode {
  useEffect(() => go("/"), [go]);
  return null;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The box to write a note in, and the button that signs it; what the write throws is said under it. */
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
      <h2>{t("写一条")}</h2>
      <textarea
        rows={3}
        dir="auto"
        placeholder={t("写点什么")}
        aria-label={t("写一条")}
        value={draft}
        onChange={(e) => actions.type(e.target.value)}
      />
      <div className="acts">
        <button type="button" className="btn primary" disabled={busy} onClick={send}>
          {t("发送")}
        </button>
      </div>
      <p className="muted">{error}</p>
    </>
  );
}

/** The person's notes; before they are read, nothing; with none, the line that says so. */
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
  return ready ? <p className="muted">{words.log("暂无记录")}</p> : null;
}

/** A note says nothing more than its time while the city has it; one that waits or was not kept says which, in a word. */
function Note({ note, t }: { readonly note: NoteRow; readonly t: T }): ReactNode {
  return (
    <li>
      <div dir="auto">{note.text ?? t("（没有正文）")}</div>
      <div className="muted meta">
        <span>{clockOf(note.at, Date.now())}</span>
        {note.unkept ? <span className="unkept">{t("被拒绝")}</span> : note.pending ? <Unsent t={t} /> : null}
      </div>
    </li>
  );
}

/**
 * The word on a note written here that the city has not kept yet. Both words are on the page and the shell's
 * stylesheet shows the one that is true now (@pol/ui-city's city.css: 未发送 while the city cannot be reached, 正在发送
 * while it can). @pol/ui-kit/unsent draws the same, in source words only; this one says them in the person's.
 */
function Unsent({ t }: { readonly t: T }): ReactNode {
  return (
    <span className="unsent">
      <span className="off">{t("未发送")}</span>
      <span className="on">{t("正在发送")}</span>
    </span>
  );
}
