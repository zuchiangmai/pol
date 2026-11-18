// The kernel's own dialog (zumind 0132), `ctx.confirm`. It is shown with
// showModal(), in the top layer, above anything a page draws; no app can call
// it (it lists no appSurface) and no app has a document to click it with.
// Without a document there is no one to ask, and the answer is no.

import type { RecordInput } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { Confirmer } from "./keys.ts";

declare module "cordis" {
  interface Context {
    confirm: ConfirmService;
  }
}

export class ConfirmService extends Service implements Confirmer {
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }

  confirm(request: { readonly plugin: string; readonly record: RecordInput }): Promise<boolean> {
    const doc = globalThis.document;
    if (!doc) return Promise.resolve(false);
    return new Promise((resolve) => {
      const dialog = doc.createElement("dialog");
      dialog.className = "pol-confirm";
      const text = doc.createElement("p");
      text.textContent = `「${request.plugin}」要以你的身份签一条 ${request.record.type} 记录。`;
      const yes = doc.createElement("button");
      yes.className = "btn accent";
      yes.textContent = "签";
      const no = doc.createElement("button");
      no.className = "btn ghost";
      no.textContent = "不签";
      const finish = (answer: boolean): void => {
        dialog.close();
        dialog.remove();
        resolve(answer);
      };
      yes.addEventListener("click", () => finish(true));
      no.addEventListener("click", () => finish(false));
      dialog.addEventListener("cancel", () => finish(false));
      const foot = doc.createElement("div");
      foot.className = "foot";
      foot.append(no, yes);
      dialog.append(text, foot);
      doc.body.append(dialog);
      dialog.showModal();
    });
  }
}
