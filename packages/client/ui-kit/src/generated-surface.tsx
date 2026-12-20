import { type SurfaceModel, surfaceAction } from "@pol/app-kit";
import { type ReactNode, useState } from "react";
import { GeneratedField } from "./generated-field.tsx";

type Props = {
  readonly surface: SurfaceModel;
  readonly selection?: string;
  readonly onSelect?: (event: ReturnType<typeof surfaceAction>) => void;
};

function SurfaceBody({ surface, selection, onSelect }: Props) {
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(() => new Map());
  function draw(id: string): ReactNode {
    const c = surface.components.get(id);
    if (!c) return null;
    if (c.component === "Column")
      return (
        <div className="ui-gen-column" key={id}>
          {c.children.map(draw)}
        </div>
      );
    if (c.component === "Text") {
      const text = surface.data.get(c.text["@path"].slice(1));
      return typeof text === "string" ? (
        <p key={id} dir="auto">
          {text}
        </p>
      ) : null;
    }
    if (c.component === "Choices") {
      const value = surface.data.get(c.value["@path"].slice(1));
      return (
        <GeneratedField
          key={id}
          field={{ type: c.style, label: c.label, options: c.options }}
          value={typeof value === "string" ? value : ""}
          onChange={(v) => onSelect?.(surfaceAction(surface, id, String(v)))}
        />
      );
    }
    const rows = surface.data.get(c.rows["@path"].slice(1));
    if (!rows || typeof rows === "string") return null;
    const max = Math.max(1, ...rows.map((r) => r.value));
    const current = rows.find((r) => (selection ?? selected.get(id)) === r.label) ?? rows[0];
    const chart = c.component === "BarChart";
    return (
      <div key={id} className="ui-gen-metrics" data-view={c.component}>
        {rows.map((row) => {
          const active = row === current;
          return (
            <button
              type="button"
              key={row.label}
              aria-pressed={active}
              onClick={() => {
                setSelected((prev) => new Map(prev).set(id, row.label));
                onSelect?.(surfaceAction(surface, id, row.label));
              }}
            >
              <span dir="auto">{row.label}</span>
              <strong>
                {row.value} <small>{c.unit}</small>
              </strong>
              {chart ? (
                <span className="ui-gen-track" aria-hidden="true">
                  <i style={{ width: (100 * row.value) / max + "%" }} />
                </span>
              ) : (
                row.detail && <small dir="auto">{row.detail}</small>
              )}
            </button>
          );
        })}
        {chart && current?.detail && (
          <output dir="auto">
            {current.label} · {current.detail}
          </output>
        )}
      </div>
    );
  }
  return draw("root");
}

export function GeneratedSurface(props: Props) {
  return <SurfaceBody key={props.surface.surfaceId} {...props} />;
}
