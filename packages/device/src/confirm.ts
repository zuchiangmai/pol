import { domain } from "@pol/locale/words";
import { type Context, Service } from "cordis";
import type { Confirmer, ConfirmRequest } from "./keys.ts";
import { VERSION } from "./version.ts";

const tShell = domain("pol-shell");

declare module "cordis" {
  interface Context {
    confirm: ConfirmService;
  }
}

export class ConfirmService extends Service implements Confirmer {
  static readonly about = { title: "Confirmation", summary: "Ask for confirmation before signing", version: VERSION };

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
      yes.textContent = prompt?.yes ?? tShell("Sign");
      const no = doc.createElement("button");
      no.className = "btn ghost";
      no.textContent = prompt ? tShell("Cancel") : tShell("Don’t Sign");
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
        const who = doc.createElement("small");
        who.textContent = `${request.plugin} · ${request.record.type}`;
        dialog.append(head, list, who, foot);
      } else {
        const text = doc.createElement("p");
        text.textContent = tShell("“{plugin}” wants to sign a {type} record as you.", {
          plugin: request.plugin,
          type: request.record.type,
        });
        dialog.append(text, foot);
      }
      doc.body.append(dialog);
      dialog.showModal();
    });
  }
}
