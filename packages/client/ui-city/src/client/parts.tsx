import type { CityNow, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { Picture } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, type Ref, useRef } from "react";
import type { BarPicture, CityLine, CityMark, CityWord, CityWords } from "../model.ts";
import { markClass, markColors, markIcon, NO_MARK } from "./marks.ts";

export function ClosedNote({
  useCity,
  t,
}: {
  readonly useCity: SourceHook<CityNow>;
  readonly t: (key: string, params?: Readonly<Record<string, unknown>>) => string;
}): ReactNode {
  const closed = useCity((c) => c.closed);
  if (closed === undefined) return null;
  return (
    <p className="city-closed-note" role="note">
      {t("This city closed on {date}. You can only view it.", { date: fmt.date(closed) })}
    </p>
  );
}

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
      {word?.tone === "dot" ? <span className="visually-hidden">{words.os("New messages")}</span> : word?.text}
    </span>
  );
}

export function Line({ line }: { readonly line: CityLine | undefined }): ReactNode {
  const text = line?.text ?? "";
  const parked = line?.parked === undefined ? undefined : String(Math.min(line.parked, 3));
  const progress = line?.progress;
  return (
    <p className={text === "" ? "city-line" : "city-line said"} data-flow={line?.flow} data-parked={parked}>
      <span>{text}</span>
      <i
        className={line ? `city-line-bar ${line.flow}` : "city-line-bar"}
        {...(progress === undefined
          ? { "aria-hidden": true }
          : {
              role: "progressbar",
              "aria-label": text,
              "aria-valuemin": 0,
              "aria-valuemax": 100,
              "aria-valuenow": Math.round(progress * 100),
              style: { "--city-first": progress } as CSSProperties,
            })}
      />
    </p>
  );
}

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

export function useWordPress(word: CityWord | undefined, need: () => void, open: () => void) {
  const box = useRef<HTMLSpanElement>(null);
  const press = (event: { readonly target: EventTarget }): void => {
    if (word?.tone === "bad" && event.target instanceof Node && box.current?.contains(event.target)) need();
    else open();
  };
  return { box, press };
}

export function BarWord({ useMark, need }: { readonly useMark: SourceHook<CityMark>; readonly need: () => void }): ReactNode {
  const word = useMark((m) => m.word);
  const said = word?.tone === "dot" ? undefined : word;
  return (
    <span className="city-bar-word" aria-live="polite">
      {said === undefined ? null : said.tone === "bad" ? (
        <button type="button" className="city-word bad" onClick={need}>
          {said.text}
        </button>
      ) : (
        <span className={`city-word ${said.tone}`}>{said.text}</span>
      )}
    </span>
  );
}
