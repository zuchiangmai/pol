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

export function pickMaterialEditionLang(
  editions: readonly { readonly lang: string }[],
  activeLang?: string,
  manualOverride?: string,
): string | undefined {
  const languages = [...new Set(editions.map((a) => a.lang))];
  if (languages.length === 0) return undefined;
  if (manualOverride !== undefined && languages.includes(manualOverride)) return manualOverride;
  const target = activeLang?.trim();
  if (target && target !== "und") {
    const exact = languages.find((l) => l === target);
    if (exact !== undefined) return exact;
    const base = target.split("-")[0]?.toLowerCase();
    if (base) {
      const prefix = languages.find((l) => l.split("-")[0]?.toLowerCase() === base);
      if (prefix !== undefined) return prefix;
    }
  }
  const en = languages.find((l) => l === "en" || l.split("-")[0]?.toLowerCase() === "en");
  if (en !== undefined) return en;
  if (languages.includes("")) return "";
  return languages[0];
}

export function useManuscript(item: MaterialItem, t: PostTranslate, activeLang?: string) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<{ itemId: string; activeLang: string; lang: string }>();
  const articles = item.article?.articles ?? item.deck?.articles ?? [];
  const languages = [...new Set(articles.map((a) => a.lang))];
  const normActive = activeLang?.trim() ?? "";
  const manual = choice?.itemId === item.id && choice.activeLang === normActive ? choice.lang : undefined;
  const preferredLang = pickMaterialEditionLang(articles, normActive, manual);
  const resolvedEdition = preferredLang !== undefined ? articles.find((a) => a.lang === preferredLang) : undefined;
  const kindLabel = resolvedMaterialWorkKind(item) === "article" ? t("Article") : t("Recap");
  const selector =
    languages.length === 2 ? (
      <fieldset aria-label={kindLabel} className="ps-lang-pair">
        {languages.map((lang) => (
          <button
            type="button"
            key={lang}
            aria-pressed={preferredLang === lang}
            onClick={() => setChoice({ itemId: item.id, activeLang: normActive, lang })}
          >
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
                setChoice({ itemId: item.id, activeLang: normActive, lang });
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
  return { preferredLang, resolvedEdition, selector };
}
