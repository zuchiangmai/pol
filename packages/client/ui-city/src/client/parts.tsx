// The city's parts every page shows, as props-only components: the word
// beside the city's mark, the line under a page's bar, the picture at the
// start of a bar, and the city's mark at its end. The factories (bar.tsx) and
// the sheet (sheet.tsx) draw them from the model's sources.

import type { SourceHook } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { Picture } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, type Ref, useRef } from "react";
import type { BarPicture, CityLine, CityMark, CityWord, CityWords } from "../model.ts";
import { markClass, markColors, markIcon, NO_MARK } from "./marks.ts";

/**
 * The word beside the city's mark: 离线, 正在发送 2 项, or a dot for something new in another city, which says so to
 * a screen reader. Always on the page and read out as it changes; hidden while there is nothing to say.
 */
export function Word({
  word,
  words,
  ref,
}: {
  readonly word: CityWord | undefined;
  readonly words: CityWords;
  readonly ref?: Ref<HTMLSpanElement>;
}): ReactNode {
  return (
    <span ref={ref} className={word ? `city-word ${word.tone}` : "city-word"} hidden={word === undefined} aria-live="polite">
      {word?.tone === "dot" ? <span className="visually-hidden">{words.os("有新消息")}</span> : word?.text}
    </span>
  );
}

/** The line under a page's bar: a thin line that moves, with words when it has some; hidden while there is nothing to say. */
export function Line({ line }: { readonly line: CityLine | undefined }): ReactNode {
  return (
    <p className="city-line" hidden={line === undefined}>
      {line && line.text !== "" ? <span>{line.text}</span> : null}
      {line ? <i className={`city-line-bar ${line.flow}`} /> : null}
    </p>
  );
}

/**
 * The picture at the start of a page's bar: one of the city's pictures (the parts library's Picture), or an installed
 * app's own mark, as on its tile; `title` when the picture stands for the page's name.
 */
export function BarImage({ picture, title }: { readonly picture: BarPicture; readonly title: string | undefined }): ReactNode {
  if ("art" in picture) {
    return (
      <Picture
        art={picture.art}
        {...(title === undefined ? {} : { title })}
        {...(picture.ground === undefined ? {} : { ground: picture.ground })}
      />
    );
  }
  const app = picture.app;
  const colors = app ? markColors(app) : undefined;
  return (
    <span
      className={`dot ${app ? markClass(app) : "app"}`}
      style={colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined}
      title={title}
    >
      <Icon name={markIcon(app ?? NO_MARK)} />
    </span>
  );
}

export interface MarkProps {
  readonly useMark: SourceHook<CityMark>;
  /** The city's DID, and its name as the shell says it. */
  readonly did: string;
  readonly name: string;
  readonly open: () => void;
  readonly need: () => void;
  readonly words: CityWords;
}

/**
 * What a press on a button with the word in it does: on 身份未注册 (the word, not the rest of the button), asks the
 * person for the recovery key; else what the button does.
 */
export function useWordPress(word: CityWord | undefined, need: () => void, open: () => void) {
  const box = useRef<HTMLSpanElement>(null);
  const press = (event: { readonly target: EventTarget }): void => {
    if (word?.tone === "bad" && event.target instanceof Node && box.current?.contains(event.target)) need();
    else open();
  };
  return { box, press };
}

/**
 * The city's mark at the end of a page's bar: its sigil, its name in words a screen reader reads (beside the word,
 * which an aria-label would hide), and the word. Pressing it opens the city's sheet.
 */
export function Mark({ useMark, did, name, open, need, words }: MarkProps): ReactNode {
  const word = useMark((m) => m.word);
  const { box, press } = useWordPress(word, need, open);
  return (
    <button type="button" className="city-mark" title={name} onClick={press}>
      <i>
        <Sigil value={did} size={24} />
      </i>
      <span className="visually-hidden">{name}</span>
      <Word ref={box} word={word} words={words} />
    </button>
  );
}
