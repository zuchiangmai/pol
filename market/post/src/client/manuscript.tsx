import { useState } from "react";
import { type MaterialItem, resolvedMaterialWorkKind } from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";

function languageOptionLabel(code: string, t: PostTranslate): string {
  if (!code) return t("Original");
  if (code === "en") return "English";
  if (code === "zh-Hans" || code === "zh") return "中文";
  return code;
}

export function useManuscript(item: MaterialItem, t: PostTranslate) {
  const [choice, setChoice] = useState<{ itemId: string; lang: string }>();
  const articles = item.article?.articles ?? item.deck?.articles ?? [];
  const languages = [...new Set(articles.map((a) => a.lang))];
  const preferredLang =
    choice?.itemId === item.id && languages.includes(choice.lang) ? choice.lang : languages.includes("") ? "" : languages[0];
  const kindLabel = resolvedMaterialWorkKind(item) === "article" ? t("Article") : t("Recap");
  const selector =
    languages.length > 1 ? (
      <label className="ps-draft-meta-bar">
        {kindLabel}
        <select className="ps-filter-select" value={preferredLang} onChange={(ev) => setChoice({ itemId: item.id, lang: ev.target.value })}>
          {languages.map((lang) => (
            <option key={lang} value={lang}>
              {languageOptionLabel(lang, t)}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return { preferredLang, selector };
}
