import { fmt } from "@pol/locale/words";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import { type MaterialItem, resolvedMaterialWorkKind } from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";

function languageOptionLabel(code: string, t: PostTranslate): string {
  if (!code) return t("Original");
  if (code === "en") return "English";
  if (code === "zh-Hans" || code === "zh") return "中文";
  return fmt.language(code);
}

export function useManuscript(item: MaterialItem, t: PostTranslate) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<{ itemId: string; lang: string }>();
  const articles = item.article?.articles ?? item.deck?.articles ?? [];
  const languages = [...new Set(articles.map((a) => a.lang))];
  const preferredLang =
    choice?.itemId === item.id && languages.includes(choice.lang) ? choice.lang : languages.includes("") ? "" : languages[0];
  const kindLabel = resolvedMaterialWorkKind(item) === "article" ? t("Article") : t("Recap");
  const selector =
    languages.length === 2 ? (
      <fieldset aria-label={kindLabel} className="ps-lang-pair">
        {languages.map((lang) => (
          <button type="button" key={lang} aria-pressed={preferredLang === lang} onClick={() => setChoice({ itemId: item.id, lang })}>
            <span lang={lang || undefined}>{languageOptionLabel(lang, t)}</span>
          </button>
        ))}
      </fieldset>
    ) : languages.length > 2 ? (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className="ps-manuscript-lang" aria-label={`${kindLabel} · ${languageOptionLabel(preferredLang ?? "", t)}`}>
            <span>{languageOptionLabel(preferredLang ?? "", t)}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="ps-insert-options" aria-label={kindLabel}>
          {languages.map((lang) => (
            <button
              type="button"
              key={lang}
              aria-pressed={preferredLang === lang}
              onClick={() => {
                setChoice({ itemId: item.id, lang });
                setOpen(false);
              }}
            >
              <span lang={lang || undefined}>{languageOptionLabel(lang, t)}</span>
              {preferredLang === lang ? <Check size={14} aria-hidden="true" /> : null}
            </button>
          ))}
        </PopoverContent>
      </Popover>
    ) : null;
  return { preferredLang, selector };
}
