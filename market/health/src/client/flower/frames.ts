const IN = 0.4;
const SOFT = "cubic-bezier(.37, 0, .63, 1)";
const SHUT = { petal: "translateX(0) scale(.3)", solid: 0.42, turn: "rotate(-120deg)" } as const;
const OPEN = { petal: "translateX(50%) scale(1)", solid: 0.72, turn: "rotate(0deg)" } as const;

export interface Moves {
  petal: Keyframe[];
  turn: Keyframe[];
  glow: Keyframe[];
  trail: Keyframe[];
  ms: number;
}

interface Turning {
  sec: number;
  open: boolean;
}

function movesOf(turnings: readonly Turning[], total: number, light: (sec: number) => number): Moves {
  const at = (sec: number) => ({ offset: Math.min(1, sec / total), easing: SOFT });
  const trail: Keyframe[] = [{ offset: 0, opacity: 0, transform: `${OPEN.turn} scale(1)` }];
  for (const [i, t] of turnings.entries()) {
    const next = turnings[i + 1];
    if (!t.open || !next || next.open) continue;
    const long = next.sec - t.sec;
    trail.push(
      { ...at(t.sec), opacity: 0, transform: `${OPEN.turn} scale(1)`, easing: "ease-out" },
      { ...at(t.sec + long * 0.2), opacity: 0.4 * light(t.sec), transform: "rotate(-10deg) scale(.98)", easing: "ease-in-out" },
      { ...at(t.sec + long * 0.85), opacity: 0, transform: "rotate(-50deg) scale(.8)" },
    );
  }
  trail.push({ offset: 1, opacity: 0, transform: `${OPEN.turn} scale(1)` });
  return {
    petal: turnings.map((t) => ({ ...at(t.sec), opacity: (t.open ? OPEN : SHUT).solid, transform: (t.open ? OPEN : SHUT).petal })),
    turn: turnings.map((t) => ({ ...at(t.sec), transform: (t.open ? OPEN : SHUT).turn })),
    glow: turnings.map((t) => ({ ...at(t.sec), opacity: light(t.sec) })),
    trail,
    ms: total * 1000,
  };
}

export function restingMoves(perMinute: number, breaths: number): Moves {
  const long = 60 / perMinute;
  const turnings: Turning[] = [{ sec: 0, open: true }];
  let sec = long * (1 - IN);
  for (let i = 0; i < breaths; i++) {
    turnings.push({ sec, open: false }, { sec: sec + long * IN, open: true });
    sec += long;
  }
  return movesOf(turnings, sec - long * (1 - IN), () => 1);
}

export function guidedMoves(lengths: readonly number[], still: boolean, light: (sec: number) => number): Moves {
  const turnings: Turning[] = [];
  let sec = 0;
  for (const long of lengths) {
    turnings.push({ sec, open: false }, { sec: sec + long * IN, open: true });
    sec += long;
  }
  turnings.push({ sec, open: false });
  const moves = movesOf(turnings, sec, light);
  if (!still) return moves;
  const glow = turnings.map((t, i) => ({ ...moves.glow[i], opacity: light(t.sec) * (t.open ? 1 : 0.45) }));
  return { ...moves, petal: [], turn: [], trail: [], glow };
}
