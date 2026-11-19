// V0.2's 扫码 sheet (lib/ui.js scan): the camera when there is one, opened as
// V0.2's lens opens it, and a field to paste the code into. The passport is a
// boot plugin with a real document, so this is plain DOM over the page, like
// V0.2's sheet; the camera kit is V0.2's own (packages/ui/src/v02/lib/ui.js),
// loaded when the sheet first opens. The QR is read on this device only.

import { domain } from "@pol/ui/words";

const tPassport = domain("passport");
const tOs = domain("os");

/** Takes a scanned or pasted code: true when it was taken (the sheet closes), or what to say under the field. */
export type Take = (code: string) => Promise<true | string>;

type Lens = (box: HTMLElement, onHit: (code: string) => void, options?: { auto?: boolean }) => () => void;

async function lensOf(): Promise<Lens> {
  // @ts-expect-error V0.2's kit is plain JavaScript with no types; it is carried as it was (zumind 0144).
  const kit = (await import("../../ui/src/v02/lib/ui.js")) as { lens: Lens };
  return kit.lens;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] {
  return Object.assign(doc.createElement(tag), props);
}

/** Opens the sheet over the page. Returns the way to close it (the camera stops with it). */
export function openScanner(doc: Document, title: string, hint: string, take: Take): () => void {
  // `v02` dresses the camera box as V0.2 did (packages/ui/src/v02/style.css).
  const wrap = el(doc, "div", { className: "sheet-wrap on v02 pp-scan" });
  const dim = el(doc, "div", { className: "sheet-dim" });
  const sheet = el(doc, "div", { className: "sheet" });
  const cam = el(doc, "div", { className: "cam" });
  const input = el(doc, "input", { className: "field grow", placeholder: tOs("粘贴码"), autocomplete: "off" });
  const ok = el(doc, "button", { className: "btn primary", type: "button", textContent: tPassport("确定") });
  const err = el(doc, "p", { className: "say bad" });
  const row = el(doc, "div", { className: "row" });
  row.append(input, ok);
  sheet.append(
    el(doc, "h2", { textContent: title }),
    ...(hint ? [el(doc, "p", { className: "meta", textContent: hint })] : []),
    cam,
    row,
    err,
  );
  wrap.append(dim, sheet);
  doc.body.append(wrap);

  let done = false;
  let off: (() => void) | undefined;
  const close = (): void => {
    if (done) return;
    done = true;
    off?.();
    wrap.remove();
  };
  const tryCode = async (code: string): Promise<void> => {
    if (done) return;
    const said = await take(code.trim()).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (said === true) close();
    else err.textContent = said || tPassport("此码无效");
  };
  ok.onclick = () => {
    if (input.value.trim()) void tryCode(input.value);
    else err.textContent = tOs("请先粘贴");
  };
  input.oninput = () => {
    err.textContent = "";
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter") ok.click();
  };
  dim.onclick = close;
  void lensOf().then(
    (lens) => {
      if (!done) off = lens(cam, (code) => void tryCode(code));
    },
    () => {
      cam.remove();
    },
  );
  return close;
}
