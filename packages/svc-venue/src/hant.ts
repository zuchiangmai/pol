import type { Manuscript, ManuscriptPara } from "@pol/app-kit/kinds";
import { Converter } from "opencc-js";

const cn2tw = Converter({ from: "cn", to: "tw" });
const fixSign = (x: string): string => x.replace(/(?<![標書抽求牙竹])籤(?![筒詩])/g, "簽");
const fixDry = (x: string): string => x.replace(/偏幹/g, "偏乾");

export function toTraditionalChinese(simplified: string): string {
  if (!simplified) return simplified;
  return fixDry(fixSign(cn2tw(simplified)));
}

function paraToMarked(para: ManuscriptPara): string {
  let text = para.text;
  for (const [start, end] of [...(para.marks ?? [])].reverse()) {
    text = `${text.slice(0, start)}**${text.slice(start, end)}**${text.slice(end)}`;
  }
  return text;
}

function markedToParaText(raw: string): Pick<ManuscriptPara, "text" | "marks"> {
  const marks: [number, number][] = [];
  let text = "";
  for (const [i, part] of raw.split("**").entries()) {
    if (i % 2 === 1 && part) marks.push([text.length, text.length + part.length]);
    text += part;
  }
  return { text, ...(marks.length > 0 ? { marks } : {}) };
}

export function manuscriptToTraditionalChinese(source: Manuscript): Manuscript {
  return {
    ...(source.title !== undefined ? { title: toTraditionalChinese(source.title) } : {}),
    ...(source.subtitle !== undefined ? { subtitle: toTraditionalChinese(source.subtitle) } : {}),
    ...(source.lead !== undefined ? { lead: toTraditionalChinese(source.lead) } : {}),
    sections: source.sections.map((sec) => ({
      slide: sec.slide,
      t: sec.t,
      ...(sec.title !== undefined ? { title: toTraditionalChinese(sec.title) } : {}),
      paragraphs: sec.paragraphs.map((p) => {
        const { text: _text, marks: _marks, cite, alt, ...rest } = p;
        const converted = markedToParaText(toTraditionalChinese(paraToMarked(p)));
        return {
          ...rest,
          ...converted,
          ...(alt !== undefined ? { alt: toTraditionalChinese(alt) } : {}),
          ...(cite !== undefined ? { cite: toTraditionalChinese(cite) } : {}),
        };
      }),
    })),
  };
}
