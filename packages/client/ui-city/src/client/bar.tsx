// The city's three parts other pages draw, each a dsh Component Factory
// (client/index.ts registers them; @pol/ui dsh.ts declares them): a page
// draws one with `renderFactorySlot(name, props)` and needs nothing of the
// city's itself.
//
// - city.bar: a page's bar. The way back (to the desktop, or one step back
//   when the page was opened from another of the shell's pages), the page's
//   picture and its name, and at its end the city's mark.
// - city.line: the line under a page's bar.
// - city.button: the desktop's city button: the city's sigil and name, 参观
//   or 待准入 while the person is not a resident, the word, and the arrow
//   that says it opens something.

import type { FactoryProps } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { cameFrom } from "@pol/ui-layout/back";
import type { ReactNode } from "react";
import { Line, Mark, Picture, useWordPress, Word } from "./parts.tsx";

export function CityBar({
  title,
  picture,
  named = true,
  useMark,
  useCity,
  usePanelInfo,
  open,
  need,
  back,
  words,
  t,
}: FactoryProps<"city.bar">): ReactNode {
  const fromShell = usePanelInfo((info) => cameFrom(info) !== undefined);
  const did = useCity((c) => c.did);
  const name = useCity((c) => c.name) || t("本城");
  const backTitle = fromShell ? words.os("返回") : words.os("返回桌面");
  return (
    <div className="v2bar">
      <button type="button" className="sq dark" title={backTitle} aria-label={backTitle} onClick={back}>
        <Icon name="i-left" />
      </button>
      <Picture picture={picture} title={named ? undefined : title} />
      {named ? <h1>{title}</h1> : null}
      <Mark useMark={useMark} did={did} name={name} open={open} need={need} words={words} />
    </div>
  );
}

export function CityLine({ useMark }: FactoryProps<"city.line">): ReactNode {
  const line = useMark((m) => m.line);
  return <Line line={line} />;
}

export function CityButton({ useMark, useCity, open, need, words, t }: FactoryProps<"city.button">): ReactNode {
  const did = useCity((c) => c.did);
  const name = useCity((c) => c.name) || t("本城");
  const visit = useMark((m) => m.visit);
  const word = useMark((m) => m.word);
  const { box, press } = useWordPress(word, need, open);
  return (
    <button type="button" className="city-btn" title={t("本城")} onClick={press}>
      <i className="city-sig">
        <Sigil value={did} size={28} />
      </i>
      <span>{name}</span>
      <span className="city-visit" hidden={visit === undefined}>
        {visit === "waiting" ? words.os("待准入") : words.os("参观")}
      </span>
      <Word ref={box} word={word} words={words} />
      <i className="chev">
        <Icon name="i-down" />
      </i>
    </button>
  );
}
