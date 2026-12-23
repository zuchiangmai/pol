import { type Manuscript, manuscriptTranslationFields } from "@pol/app-kit/kinds";
import { Converter } from "opencc-js";

const cn2tw = Converter({ from: "cn", to: "tw" });
const t2cn = Converter({ from: "t", to: "cn" });
const fixSign = (x: string): string => x.replace(/(?<![標書抽求牙竹])籤(?![筒詩])/g, "簽");
const fixDry = (x: string): string => x.replace(/偏幹/g, "偏乾");

export function toTraditionalChinese(simplified: string): string {
  if (!simplified) return simplified;
  return fixDry(fixSign(cn2tw(simplified)));
}

export const toSimplifiedChinese = (chinese: string): string => t2cn(chinese);

const convertManuscript = (source: Manuscript, convert: (text: string) => string): Manuscript => {
  const fields = manuscriptTranslationFields(source);
  return fields.build(new Map(fields.lines.map(({ t, text }) => [t, convert(text)])));
};

export const manuscriptToTraditionalChinese = (source: Manuscript): Manuscript => convertManuscript(source, toTraditionalChinese);
export const manuscriptToSimplifiedChinese = (source: Manuscript): Manuscript => convertManuscript(source, toSimplifiedChinese);
