/** The button that opened the menu holding `at`, or null when `at` is not inside a menu. */
export function menuTrigger(at: Element): HTMLElement | null {
  const menu = at.closest("[role=menu]");
  if (!menu) return null;
  const byControls = menu.id ? document.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`) : null;
  if (byControls instanceof HTMLElement) return byControls;
  const label = menu.getAttribute("aria-labelledby");
  const byLabel = label ? document.getElementById(label) : null;
  return byLabel instanceof HTMLElement ? byLabel : null;
}
