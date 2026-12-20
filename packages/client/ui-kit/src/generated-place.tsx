import { Check, ChevronDown, Globe2, MapPin, Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ControlProps } from "./generated-controls.tsx";
import "./generated-place.css";

export interface PlaceOption {
  readonly id: string;
  readonly name: string;
  readonly detail?: string;
  readonly capacity?: number;
  readonly state?: "available" | "busy" | "review" | "mine" | "pending" | "small" | "closed";
}
type Address = { readonly label: string; readonly place: string };
type PlaceProps = ControlProps & {
  readonly value: string;
  readonly onChange: (value: string, id?: string) => void;
  readonly maxLength?: number | undefined;
  readonly options?: readonly PlaceOption[] | undefined;
  readonly selectedId?: string | undefined;
  readonly loading?: boolean | undefined;
  readonly failed?: boolean | undefined;
  readonly retry?: (() => void) | undefined;
  readonly localOnly?: boolean | undefined;
  readonly search?: ((query: string) => Promise<readonly Address[]>) | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
};
function norm(text: string) {
  return text.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/g, " ");
}
export function placeUnavailable(item: PlaceOption) {
  return item.state === "mine" || item.state === "busy" || item.state === "closed" || item.state === "pending" || item.state === "small";
}
function stateOf(item: PlaceOption, t: (s: string) => string) {
  switch (item.state) {
    case "available":
      return t("Available");
    case "busy":
      return t("Time taken");
    case "review":
      return t("Approval required");
    case "mine":
      return t("Your booking");
    case "pending":
      return t("Awaiting approval");
    case "closed":
      return t("Unavailable");
    case "small":
      return t("Too small");
  }
}
export function GeneratedPlacePicker({
  label,
  value,
  onChange,
  options = [],
  selectedId,
  localOnly = false,
  loading = false,
  failed = false,
  retry,
  search,
  disabled = false,
  maxLength = 120,
  required = false,
  className = "",
  onOpenChange,
  t = (s) => s,
}: PlaceProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLFieldSetElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const revision = useRef(0);
  const restoreFocus = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [addresses, setAddresses] = useState<readonly Address[] | "searching" | "error">();
  const matches = options.filter((v) => norm(v.name) === norm(value));
  const selected = selectedId ? options.find((v) => v.id === selectedId) : matches.length === 1 ? matches[0] : undefined;
  const text = query.trim();
  const exact = options.some((v) => norm(v.name) === norm(text));
  const custom = !loading && !failed && !localOnly && !!text && !exact && text.length <= maxLength;
  const filtered = options.filter((v) => !text || norm(`${v.name} ${v.detail ?? ""}`).includes(norm(text)));
  const info = (v: PlaceOption) => {
    const detail = [
      v.detail !== v.name ? v.detail : "",
      v.capacity && v.capacity > 0 ? t("Up to {n} people").replace("{n}", String(v.capacity)) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <>
        <span className="ui-venue-copy">
          <strong dir="auto">{v.name}</strong>
          {detail && <small dir="auto">{detail}</small>}
        </span>
        {v.state && (
          <span className="ui-venue-status" data-status={v.state}>
            {stateOf(v, t)}
          </span>
        )}
      </>
    );
  };
  const changeOpen = useCallback(
    (next: boolean, focus = true) => {
      revision.current++;
      setAddresses(undefined);
      setQuery("");
      setActive(-1);
      restoreFocus.current = !next && focus;
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
    if (open) input.current?.focus({ preventScroll: true });
    return () => {
      revision.current++;
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !field.current?.contains(e.target)) changeOpen(false, false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open, changeOpen]);
  useEffect(() => {
    if (active >= 0) list.current?.children.item(active)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  const pick = (item: PlaceOption) => {
    if (disabled || placeUnavailable(item) || loading) return;
    onChange(item.name, item.id);
    changeOpen(false);
  };
  const applyAddress = (place: string) => {
    if ((place && (loading || failed)) || localOnly || disabled || place.length > maxLength || (!place && required)) return;
    onChange(place);
    changeOpen(false);
  };
  const find = async () => {
    if (!search || text.length < 2 || text.length > 100 || disabled) return;
    const seq = ++revision.current;
    setAddresses("searching");
    try {
      const results = await search(text);
      if (seq === revision.current) setAddresses(results.filter((a) => a.place.trim() && a.place.length <= maxLength));
    } catch {
      if (seq === revision.current) setAddresses("error");
    }
  };
  const shown = selected?.name ?? (localOnly && selectedId === value ? "" : value);
  return (
    <fieldset
      className={`ui-gen-field ui-gen-control ui-venue ${className}`}
      ref={field}
      data-field="place"
      data-expanded={open}
      aria-label={label}
      onBlur={(e) => {
        if (open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) changeOpen(false, false);
      }}
      onKeyDown={(e) => {
        if (!e.nativeEvent.isComposing && open && e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          changeOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="ui-venue-trigger"
        ref={trigger}
        hidden={open}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        aria-label={[label, shown, selected && stateOf(selected, t)].filter(Boolean).join(" · ")}
        onClick={() => changeOpen(!open)}
      >
        <MapPin size={18} aria-hidden />
        {selected ? (
          info(selected)
        ) : (
          <span className="ui-venue-copy">
            <strong dir="auto" data-empty={!shown}>
              {shown || (loading ? t("Checking…") : localOnly ? t("Choose Space") : t("Add Location"))}
            </strong>
          </span>
        )}
        {!open && failed && <small role="status">{t("Couldn’t load spaces.")}</small>}
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && (
        <div id={id} className="ui-venue-panel">
          <div className="ui-venue-query">
            <Search size={16} aria-hidden />
            <input
              ref={input}
              type="text"
              aria-label={label}
              autoComplete="off"
              placeholder={localOnly ? t("Search spaces") : t("Search spaces or enter an address")}
              maxLength={maxLength}
              value={query}
              role="combobox"
              aria-expanded={true}
              aria-autocomplete="list"
              aria-controls={`${id}-list`}
              aria-activedescendant={filtered[active] ? `${id}-${active}` : undefined}
              disabled={disabled}
              onChange={(e) => {
                revision.current++;
                setAddresses(undefined);
                setActive(-1);
                setQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const dir = e.key === "ArrowDown" ? 1 : -1;
                  for (let i = 1; i <= filtered.length; i++) {
                    const index = ((active < 0 && dir === -1 ? 0 : active) + dir * i + filtered.length) % filtered.length;
                    const next = filtered[index];
                    if (next && !placeUnavailable(next)) {
                      setActive(index);
                      break;
                    }
                  }
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  const hit =
                    filtered[active] ?? (filtered.length === 1 && norm(filtered[0]?.name ?? "") === norm(text) ? filtered[0] : undefined);
                  if (hit) pick(hit);
                  else if (custom && !filtered.length) applyAddress(text);
                }
              }}
            />
            <button type="button" aria-label={t("Close")} onClick={() => changeOpen(false)}>
              <X size={16} aria-hidden />
            </button>
          </div>
          <div className="ui-venue-list" id={`${id}-list`} role="listbox" aria-label={label} ref={list} aria-busy={loading}>
            {filtered.map((v, i) => (
              <button
                type="button"
                key={v.id}
                id={`${id}-${i}`}
                role="option"
                aria-selected={selected?.id === v.id}
                data-active={active === i}
                disabled={disabled || loading || placeUnavailable(v)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(v)}
              >
                {info(v)}
                {selected?.id === v.id && <Check size={16} aria-hidden />}
              </button>
            ))}
          </div>
          {loading ? (
            <small role="status">{t("Checking…")}</small>
          ) : failed ? (
            <div className="ui-venue-note">
              <small role="status">{t("Couldn’t load spaces.")}</small>
              {retry && (
                <button type="button" onClick={retry}>
                  {t("Try Again")}
                </button>
              )}
            </div>
          ) : !filtered.length && localOnly ? (
            <small role="status">{t("No matching spaces.")}</small>
          ) : null}
          {custom && (
            <button type="button" data-place-use="" onClick={() => applyAddress(text)}>
              <MapPin size={16} aria-hidden />
              {t("Use “{place}”").replace("{place}", () => text)}
            </button>
          )}
          {search && !failed && !loading && !localOnly && text.length >= 2 && text.length <= 100 && !exact && (
            <button type="button" data-place-search="" onClick={() => void find()} disabled={addresses === "searching"}>
              <Globe2 size={16} aria-hidden />
              {addresses === "searching" ? t("Searching…") : addresses === "error" ? t("Retry Search") : t("Search Addresses")}
            </button>
          )}
          {addresses === "error" && <small role="status">{t("Address search unavailable.")}</small>}
          {Array.isArray(addresses) && !addresses.length && <small role="status">{t("No addresses found.")}</small>}
          {Array.isArray(addresses) &&
            addresses.map((a) => (
              <button
                type="button"
                key={JSON.stringify([a.place, a.label])}
                className="ui-venue-address"
                onClick={() => applyAddress(a.place)}
              >
                {a.label}
              </button>
            ))}
          {!text && !required && !localOnly && value && (
            <button type="button" data-place-remove="" onClick={() => applyAddress("")}>
              {t("Remove Location")}
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}
