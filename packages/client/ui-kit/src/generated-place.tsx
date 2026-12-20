import { MapPin } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ControlProps } from "./generated-controls.tsx";
import { GeneratedField } from "./generated-field.tsx";

type PlaceProps = ControlProps & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly maxLength?: number | undefined;
};

type Pin = { lat: string; lon: string };
const decode = (value: string) => {
  const match = /^(.*?)\s*\((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)$/u.exec(value);
  return match ? { name: match[1] ?? "", lat: match[2] ?? "", lon: match[3] ?? "" } : { name: value, lat: "", lon: "" };
};
function coordinate(value: string, bound: number) {
  const n = Number(value);
  return /^-?(?:\d+\.?\d*|\.\d+)$/u.test(value) && Math.abs(n) <= bound ? n : undefined;
}
function quantize(n: number, bound: number) {
  return String(+Math.max(-bound, Math.min(bound, n)).toFixed(6));
}

function World() {
  return (
    <svg className="ui-gen-world" aria-hidden="true" viewBox="-180 -90 360 180" preserveAspectRatio="none">
      <path d="M-168 -66l25 -5 31 2 13 -5 11 8 24 8 12 10-18 5-10 13 -1 6-6 -5-8 1-3 9 11 2 8 10-10 -3-9 -7-10 -5-7 -9-5 -1-9 -18-11 -11-18 -3-9 -4 11 -7-10 -2-10 4Z M-74 -76l14 -5 31 -2 13 5-6 10-20 9-7 -5-4 -6-13 -2Z M-80 -8l10 -4 18 5 7 5 11 9-5 10-3 7-8 4-9 12-10 14-5 -6 2 -16-4 -13-5 -8 3 -12Z M-17 -15l5 -15 10 -6 12 -1 5 5 9 1 9 5 4 10 10 7 5 -2-4 10-7 6-3 16-11 14-8 1-6 -8-2 -13-3 -10-10 1-11 -7Z M-10 -36l1 -8 10 -1-7 -5 12 -8 5 1-5 -4 11 -7 11 -3 5 4-8 9 8 -4 8 -7 13 -4 9 5 20 -4 22 -4 14 5 20 1 10 4 17 1 13 6-14 4-9 10-5 -10-11 1-7 12-12 6 1 8-6 5-8 2-1 8-6 4-2 -6-5 -3-9 -2-6 12-4 1-7 -15-7 -3-7 -3-2 6-9 5-6 -7-4 -11-8 -3-6 5-6 -7-4 -1 2 6-6 -4-4 2-3 3Z M-9 -52l5 -7 6 6-5 4Z M131 -33l9 -10 4 2-5 9-8 3Z M109 1l9 -5 2 6-5 5Z M95 -5l11 8 6 6-11 -3Z M131 1l13 3 7 6-10 -1Z M113 22l9 -4 8 -7 7 3 5 -3 6 8 5 7-4 10-7 2-11 -6-13 3-5 -6Z M168 46l7 -9 2 4-7 6Z M47 15l3 3-4 8-2 -3Z M-180 78l52 -5 30 2 15 -8 18 10 24 -3 12 6 32 -7 34 1 25 -6 30 4 40 -4 33 5 15 4v13h-360Z" />
    </svg>
  );
}

export function GeneratedPlacePicker({
  label,
  value,
  onChange,
  disabled = false,
  maxLength = 120,
  required = false,
  className = "",
  t = (s) => s,
}: PlaceProps) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const current = decode(value);
  const [point, setPoint] = useState<Pin>();
  const lat = coordinate(point?.lat ?? "", 90);
  const lon = coordinate(point?.lon ?? "", 180);
  const valid = lat !== undefined && lon !== undefined;
  const proposed = `${current.name} (${String(lat)}, ${String(lon)})`.trim();
  const error = !valid
    ? point?.lat && point.lon
      ? t("Check the coordinates.")
      : ""
    : proposed.length > maxLength
      ? t("Shorten the place name.")
      : "";
  const close = () => {
    setPoint(undefined);
    toggle.current?.focus();
  };
  const apply = () => {
    if (disabled || !valid || error) return;
    onChange(proposed);
    close();
  };
  const place = (y: number, x: number) => setPoint({ lat: quantize(y, 90), lon: quantize(x, 180) });
  return (
    <div className={`ui-gen-field ui-gen-control ${className}`} data-field="place">
      <GeneratedField
        field={{ type: "text", label, maxLength, disabled, required }}
        value={value}
        onChange={(v) => {
          setPoint(undefined);
          onChange(String(v));
        }}
        action={
          <button
            type="button"
            ref={toggle}
            aria-label={point ? t("Hide Map") : t("Show Map")}
            disabled={disabled}
            aria-expanded={!!point}
            aria-controls={point ? id : undefined}
            onClick={() => setPoint(point ? undefined : { lat: current.lat, lon: current.lon })}
          >
            <MapPin size={17} aria-hidden />
          </button>
        }
      />
      {point && (
        <fieldset
          id={id}
          disabled={disabled}
          aria-label={label}
          className="ui-gen-map"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
              e.preventDefault();
              e.stopPropagation();
              apply();
            }
          }}
        >
          <button
            className="ui-gen-map-canvas"
            type="button"
            aria-label={t("Move Pin")}
            onClick={(e) => {
              if (!e.detail) {
                if (!valid) place(0, 0);
                return;
              }
              const bounds = e.currentTarget.getBoundingClientRect();
              if (bounds.width && bounds.height)
                place(90 - (180 * (e.clientY - bounds.top)) / bounds.height, (360 * (e.clientX - bounds.left)) / bounds.width - 180);
            }}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 0.01 : 1;
              const x = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
              const y = e.key === "ArrowDown" ? -step : e.key === "ArrowUp" ? step : 0;
              if (x || y) {
                e.preventDefault();
                place((lat ?? 0) + y, (lon ?? 0) + x);
              }
            }}
          >
            <World />
            {valid && <span style={{ left: `${(lon + 180) / 3.6}%`, top: `${(90 - lat) / 1.8}%` }} />}
          </button>
          <div className="ui-gen-coordinates">
            {(["lat", "lon"] as const).map((key) => {
              const label = key === "lat" ? t("Latitude") : t("Longitude");
              return (
                <label key={key}>
                  {label}
                  <span className="ui-gen-input">
                    <input
                      type="text"
                      inputMode="decimal"
                      dir="ltr"
                      value={point[key]}
                      aria-label={label}
                      maxLength={16}
                      aria-invalid={!!point[key] && (key === "lat" ? lat : lon) === undefined}
                      aria-describedby={error ? `${id}-error` : undefined}
                      onChange={(e) => setPoint({ ...point, [key]: e.target.value.trim().replace(",", ".") })}
                    />
                  </span>
                </label>
              );
            })}
          </div>
          {error && (
            <div id={`${id}-error`} role="alert">
              {error}
            </div>
          )}
          <div className="ui-gen-actions">
            {current.lat && (
              <button
                type="button"
                onClick={() => {
                  onChange(current.name);
                  close();
                }}
              >
                {t("Clear Pin")}
              </button>
            )}
            <button type="button" onClick={close}>
              {t("Cancel")}
            </button>
            <button type="button" data-use-pin="" disabled={!valid || !!error} onClick={apply}>
              {t("Use Pin")}
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
