import { type ReactNode, useRef } from "react";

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
