// The city's parts every page shows, as props-only components: the word
// beside the desktop's city button, the line under a page's bar, the picture
// at the start of a bar, and the word at its end. The factories (bar.tsx) and
// the sheet (sheet.tsx) draw them from the model's sources.

import type { CityNow, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { Picture } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, type Ref, useRef } from "react";
import type { BarPicture, CityLine, CityMark, CityWord, CityWords } from "../model.ts";
import { markClass, markColors, markIcon, NO_MARK } from "./marks.ts";

/**
 * The one line a page shows in a closed city (zumind 0184): when it closed, and that it can only be viewed. The
 * shell draws it once, in the bar every page draws (city.bar, city.switcher); nothing while the city is open.
 */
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
      {t("这座城已于 {date}关闭，只能查看。", { date: fmt.date(closed) })}
    </p>
  );
}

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

/**
 * The line under a page's bar: the road between this device (its start) and the city (its end, under the city's
 * mark), a hairline while there is nothing to say. Always on the page and always as tall, so that what it says never
 * moves the page under it; its words are at the device's end, and records that cannot leave wait there as dots.
 * A first read says how much of it is here, as a progress bar does.
 */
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
 * The word at the end of a page's bar: 离线, 正在发送 2 项, 身份未注册. Only the desktop switches cities, so the bar
 * has no city's mark and opens no sheet; the word is all it says of the city, and only 身份未注册 is pressed (it asks
 * for the recovery key). Something new in another city is the desktop's to say, not a page's.
 */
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
