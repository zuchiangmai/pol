import { useState } from "react";
import type { MaterialItem } from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";

export function useManuscript(item: MaterialItem, t: PostTranslate) {
  const [choice, setChoice] = useState<{ itemId: string; lang: string }>();
  const languages = [...new Set(item.deck?.articles.map((a) => a.lang) ?? [])];
  const preferredLang =
    choice?.itemId === item.id && languages.includes(choice.lang) ? choice.lang : languages.includes("") ? "" : languages[0];
  const selector =
    languages.length > 1 ? (
      <label className="ps-draft-meta-bar">
        {t("Manuscript")}
        <select className="ps-filter-select" value={preferredLang} onChange={(ev) => setChoice({ itemId: item.id, lang: ev.target.value })}>
          {languages.map((lang) => (
            <option key={lang} value={lang}>
              {lang || t("Original")}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return { preferredLang, selector };
}
