import type { Segment } from "../seca/seca-model.ts";
import { PARTS } from "./ring.ts";

const BOX: Record<Segment, [x: number, y: number, w: number, h: number, r: number]> = {
  torso: [38, 36, 44, 74, 10],
  rightArm: [18, 38, 16, 72, 8],
  leftArm: [86, 38, 16, 72, 8],
  rightLeg: [40, 114, 18, 82, 9],
  leftLeg: [62, 114, 18, 82, 9],
};

export function BodyFigure({ parts }: { parts: readonly Segment[] }) {
  return (
    <svg className="h-body-fig" viewBox="0 0 120 200" aria-hidden="true">
      <circle cx="60" cy="18" r="13" />
      {PARTS.map((p, i) => {
        const [x, y, width, height, rx] = BOX[p];
        return (
          <rect
            key={p}
            {...{ x, y, width, height, rx }}
            data-on={parts.includes(p) ? "" : undefined}
            style={{ animationDelay: `${(i * 1.4) / PARTS.length}s` }}
          />
        );
      })}
    </svg>
  );
}
