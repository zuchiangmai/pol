export function onChatFind(root: Element, open: () => void) {
  const shortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key.toLowerCase() !== "f" || event.ctrlKey === event.metaKey || event.altKey || event.shiftKey) return;
    if (
      root.closest("[hidden], [inert], [aria-hidden=true]") ||
      document.querySelector('dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"]')
    )
      return;
    const from = event.target instanceof Element ? event.target : document.activeElement;
    if (from && from !== document.body) {
      if (!root.contains(from)) return;
      if (from.closest("input, textarea, select, [contenteditable]") && !from.matches(".dm-capsule-input, .dm-find input")) return;
    }
    event.preventDefault();
    open();
  };
  window.addEventListener("keydown", shortcut);
  return () => window.removeEventListener("keydown", shortcut);
}
