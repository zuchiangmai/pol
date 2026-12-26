import { domain } from "@pol/locale/words";
import { ArrowUpFromLine } from "lucide-react";
import { type ReactNode, useRef } from "react";

const t = domain("health");

export function useUpload(upload: ((file: File) => void) | undefined): { input: ReactNode; pick(): void } {
  const box = useRef<HTMLInputElement>(null);
  return {
    pick: () => box.current?.click(),
    input: (
      <input
        ref={box}
        type="file"
        accept="image/*,application/pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload?.(file);
        }}
      />
    ),
  };
}

export function UploadLab({ upload }: { upload: (file: File) => void }) {
  const { input, pick } = useUpload(upload);
  return (
    <>
      {input}
      <button type="button" className="h-up" onClick={pick}>
        <ArrowUpFromLine aria-hidden="true" />
        <span className="h-up-w">{t("Upload a lab report")}</span>
        <span className="h-up-n">{t("Take a photo or upload a lab report")}</span>
      </button>
    </>
  );
}
