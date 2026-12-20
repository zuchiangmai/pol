import { ImagePlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ControlProps } from "./generated-controls.tsx";

export interface GeneratedFile {
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

type PickerProps = ControlProps & {
  readonly maxBytes: number;
  readonly value?: GeneratedFile | undefined;
  readonly onChange: (value: GeneratedFile | undefined) => void;
  readonly onBusyChange?: ((busy: boolean) => void) | undefined;
};

function imageType(bytes: Uint8Array) {
  const matches = (offset: number, ...prefix: number[]) => prefix.every((value, i) => bytes[offset + i] === value);
  if (matches(0, 137, 80, 78, 71, 13, 10, 26, 10) && matches(12, 73, 72, 68, 82)) return "image/png";
  if (matches(0, 255, 216, 255)) return "image/jpeg";
  if (matches(0, 71, 73, 70, 56) && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) return "image/gif";
  if (matches(0, 82, 73, 70, 70) && matches(8, 87, 69, 66, 80)) return "image/webp";
  return "";
}

function Preview({ file }: { file: GeneratedFile }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!URL.createObjectURL || !file.type || imageType(file.bytes) !== file.type) return;
    const url = URL.createObjectURL(new Blob([new Uint8Array(file.bytes)], { type: file.type }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file.bytes, file.type]);
  return src ? <img src={src} width={44} height={44} alt="" /> : <ImagePlus size={20} aria-hidden />;
}

function size(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.ceil(bytes / 1000)} KB`;
  return `${+(bytes / 1_000_000).toFixed(1)} MB`;
}

export function GeneratedFilePicker({
  label,
  value,
  maxBytes,
  onChange,
  onBusyChange,
  disabled = false,
  t = (s) => s,
  className = "",
  required,
}: PickerProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const notify = useRef(onBusyChange);
  const pending = useRef(false);
  const update = useRef(onChange);
  useEffect(() => {
    notify.current = onBusyChange;
    update.current = onChange;
  }, [onBusyChange, onChange]);
  useEffect(
    () => () => {
      version.current++;
      if (pending.current) notify.current?.(false);
    },
    [],
  );
  const choose = async (file?: File) => {
    if (!file || disabled) return;
    const token = ++version.current;
    setError("");
    pending.current = true;
    setBusy(true);
    notify.current?.(true);
    try {
      if (file.size > maxBytes) {
        setError(t("Image is too large."));
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (token !== version.current) return;
      const type = imageType(bytes);
      if (!type || (file.type && file.type !== type)) {
        setError(t("Choose a PNG, JPEG, GIF or WebP image."));
        return;
      }
      if (typeof createImageBitmap === "function") {
        const decoded = await createImageBitmap(file);
        decoded.close();
      }
      if (token === version.current) update.current({ name: file.name, type, bytes });
    } catch {
      if (token === version.current) setError(t("Couldn’t read the image."));
    } finally {
      if (token === version.current) {
        pending.current = false;
        setBusy(false);
        notify.current?.(false);
      }
    }
  };
  const clear = () => {
    version.current++;
    if (busy) {
      pending.current = false;
      setBusy(false);
      notify.current?.(false);
    } else onChange(undefined);
    setError("");
    input.current?.focus();
  };
  return (
    <fieldset data-field="file" disabled={disabled} data-required={required} className={`ui-gen-field ui-gen-control ${className}`}>
      <legend>{label}</legend>
      <div className="ui-gen-file" data-drag={drag} aria-busy={busy}>
        <label htmlFor={id}>
          {value ? <Preview file={value} /> : <ImagePlus size={20} aria-hidden />}
          <span>
            <strong dir="auto">{busy ? t("Reading…") : (value?.name ?? t("Choose Image"))}</strong>
            <small>{value ? size(value.bytes.length) : `≤ ${size(maxBytes)}`}</small>
          </span>
          {value && !busy && <span>{t("Replace")}</span>}
          <input
            id={id}
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            aria-label={label}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
            onDragOver={(e) => {
              e.preventDefault();
              if (!disabled) setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void choose(e.dataTransfer.files[0]);
            }}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              void choose(file);
            }}
          />
        </label>
        {(value || busy) && (
          <button type="button" aria-label={busy ? t("Cancel") : t("Remove")} onClick={clear}>
            <X size={17} aria-hidden />
          </button>
        )}
      </div>
      {error && (
        <div id={`${id}-error`} role="alert">
          {error}
        </div>
      )}
    </fieldset>
  );
}
