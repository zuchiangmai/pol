// Writing to the clipboard. When the browser's clipboard interface refuses (an app's WebView often does, and so does a
// page whose document has no focus), the old way is tried in the same click: an unseen read-only text box, selected,
// execCommand("copy"). Read-only: no keyboard on a phone; 16px: an iPhone does not zoom the page for it. False when
// neither worked, and the caller selects the text for the person to copy.

function oldCopy(text: string): boolean {
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  const was = document.activeElement;
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  if (was instanceof HTMLElement) was.focus({ preventScroll: true });
  return ok;
}

export async function writeClip(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // The old way below.
    }
  }
  return oldCopy(text);
}
