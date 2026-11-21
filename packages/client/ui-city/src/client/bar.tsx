// The city's three parts other pages draw, each a dsh Component Factory
// (client/index.ts registers them; @pol/ui dsh.ts declares them): a page
// draws one with `renderFactorySlot(name, props)` and needs nothing of the
// city's itself.
//
// - city.bar: a page's bar, the parts library's PageBar: the way back (to
//   the desktop, or one step back when the page was opened from another of
//   the shell's pages), the page's picture and its name, and in the place at
//   its end the city's mark.
// - city.line: the line under a page's bar.
// - city.button: the desktop's city button: the city's sigil and name, 参观
//   or 待准入 while the person is not a resident, the word, and the arrow
//   that says it opens something.

import type { FactoryProps } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { cameFrom } from "@pol/ui-layout/back";
import type { ReactNode } from "react";
import { BarImage, Line, Mark, useWordPress, Word } from "./parts.tsx";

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
    <PageBar
      title={title}
      picture={<BarImage picture={picture} title={named ? undefined : title} />}
      named={named}
      back={{ label: backTitle, go: back }}
      city={<Mark useMark={useMark} did={did} name={name} open={open} need={need} words={words} />}
    />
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
  const flow = useMark((m) => m.line?.flow);
  const told = useMark((m) => m.line?.text ?? "");
  const { box, press } = useWordPress(word, need, open);
  // What the line would say under a page's bar is said under the city's name here, after the word: the desktop has no
  // line. The row is there only while it says something, inside the button's own height: it moves nothing around it.
  const said = (word !== undefined && word.tone !== "dot") || told !== "";
  return (
    <button type="button" className="city-btn" title={t("本城")} onClick={press} data-flow={flow}>
      <i className="city-sig">
        <Sigil value={did} size={28} />
      </i>
      <span className="city-name">{name}</span>
      <span className="city-visit" hidden={visit === undefined}>
        {visit === "waiting" ? words.os("待准入") : words.os("参观")}
      </span>
      <i className="chev">
        <Icon name="i-down" />
        <i className="city-fresh" hidden={word?.tone !== "dot"} />
      </i>
      <span className={said ? "city-sub said" : "city-sub"}>
        <i className="city-way" aria-hidden="true" />
        <Word ref={box} word={word} words={words} />
        {told === "" ? null : <span className="city-told">{told}</span>}
      </span>
    </button>
  );
}
