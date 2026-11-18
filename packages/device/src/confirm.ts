// The kernel's own dialog (zumind 0132), `ctx.confirm`. It is shown with
// showModal(), in the top layer, above anything a page draws; no app can call
// it (it lists no appSurface) and no app has a document to click it with.
// Without a document there is no one to ask, and the answer is no.

import { type Context, Service } from "cordis";
import type { Confirmer, ConfirmRequest } from "./keys.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    confirm: ConfirmService;
  }
}

export class ConfirmService extends Service implements Confirmer {
  static readonly about = { title: "确认框", summary: "签名之前问本人", version: VERSION };

  constructor(ctx: Context) {
    super(ctx, "confirm");
  }

  confirm(request: ConfirmRequest): Promise<boolean> {
    const doc = globalThis.document;
    if (!doc) return Promise.resolve(false);
    return new Promise((resolve) => {
      const dialog = doc.createElement("dialog");
      dialog.className = "pol-confirm";
      const { prompt } = request;
      const yes = doc.createElement("button");
      yes.className = "btn accent";
      yes.textContent = prompt?.yes ?? "签";
      const no = doc.createElement("button");
      no.className = "btn ghost";
      no.textContent = prompt ? "取消" : "不签";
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
      if (prompt) {
        // The words of the record type's form (KeyService.describe). Text only
        // (textContent): what a form says becomes no markup.
        const head = doc.createElement("h4");
        head.textContent = prompt.title;
        const list = doc.createElement("dl");
        for (const [label, value] of prompt.rows) {
          const dt = doc.createElement("dt");
          dt.textContent = label;
          const dd = doc.createElement("dd");
          dd.textContent = value;
          list.append(dt, dd);
        }
        // Who asks, and for what, stays on the dialog whatever the form says.
        const who = doc.createElement("small");
        who.textContent = `${request.plugin} · ${request.record.type}`;
        dialog.append(head, list, who, foot);
      } else {
        const text = doc.createElement("p");
        text.textContent = `「${request.plugin}」要以你的身份签一条 ${request.record.type} 记录。`;
        dialog.append(text, foot);
      }
      doc.body.append(dialog);
      dialog.showModal();
    });
  }
}
