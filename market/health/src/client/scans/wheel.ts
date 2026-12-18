const STEP = 40;

export function wheelSteps(el: HTMLElement, on: (steps: number) => void): () => void {
  let sum = 0;
  const turn = (e: WheelEvent) => {
    if (e.ctrlKey) return;
    e.preventDefault();
    sum += e.deltaMode === 0 ? e.deltaY : e.deltaY * STEP;
    const steps = Math.trunc(sum / STEP);
    if (!steps) return;
    sum -= steps * STEP;
    on(steps);
  };
  el.addEventListener("wheel", turn, { passive: false });
  return () => el.removeEventListener("wheel", turn);
}
