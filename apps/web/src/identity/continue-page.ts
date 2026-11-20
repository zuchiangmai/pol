// The welcome when V0.2 left identities in this browser: 继续做这个人. One
// identity: one button. Several: one button each, the one V0.2 had open first.
// The page says what comes along and what does not, and after the choice what
// happened, in V0.2's words.

import { domain } from "@pol/ui/words";
import { labelOf, type OldEntry, type OldIdentity, type Outcome } from "@pol/upgrade/device";
import { h, messageOf } from "./dom.ts";
import "./identity.css";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export interface ContinuePageEnv {
  /** Continues as one of them (wire.ts `continueWith`: the upgrade's steps, packages/upgrade model.ts). */
  readonly run: (old: OldIdentity) => Promise<Outcome>;
  /** Moves to another page of the shell. */
  readonly go: (path: string) => void;
  /** The picture at the top of the welcome. */
  readonly mark?: Node;
}

/** What comes along to the new version, and what does not: plain and exact, as the upgrade does it. */
function terms(): HTMLElement {
  return h(
    "div",
    { class: "id-terms" },
    h(
      "p",
      {},
      h("b", {}, tId("会带过来：")),
      tId(
        "签名用的钥匙（你还是同一个人）；你在本城写过的告示、活动、报名、评审、常用地点，档案馆里的链接、文字、图片和文件，你录的录音和转写，评论，Social Layer 的设置，以及名片上的名字、介绍和链接。它们会用新版的身份重新签名。你自己装过的应用也会装上。",
      ),
    ),
    h("p", {}, h("b", {}, tId("城会照旧版的名册：")), tId("在护照里申请入城时直接准入，并恢复你原来的职务。")),
    h(
      "p",
      {},
      h("b", {}, tId("不会带过来：")),
      tId(
        "档案馆里的问答和图文稿，录音里的逐句译文和说话人名字，没领的邀请，园地的网站和播客，友人和备注名，现场、黑客松和纪念章。公开的这些由城原样封存，不会丢；只给自己看的留在旧版里。",
      ),
    ),
    h("p", {}, tId("别人在旧版里发的东西本城都留着，标着「旧版」，只能看；等他们升级以后由本人接管。")),
    h("p", {}, tId("旧版存在这台设备上的数据只读，不改也不删。")),
  );
}

/** The sentence for what continuing did. */
export function outcomeText(outcome: Outcome): string {
  if (outcome.state === "wait") {
    return outcome.why === "offline"
      ? tId(
          "无法连接到本城，还不能确定这个身份是否已在别的设备上升级过。为了不变成两个人，这台设备先不升级。联网后再点一次：那时会先查本城，已经升级过的沿用同一个新身份，没有才新建。",
        )
      : tId("本城说这个身份已在别的设备上升级过，但这台设备还没核对上。稍后再点一次，会沿用那个身份，不会新建第二个。");
  }
  // Taken: the old identity has its did:zu already and this device's key does not sign for it. The way on is the
  // same as for a key changed elsewhere, and so is the sentence until the upgrade's own view says it.
  if (outcome.state === "moved" || outcome.state === "taken") {
    return tId(
      "这个身份已在别的设备上升级过，后来又换了签名钥匙，这台设备上的旧钥匙已经不能用了。请使用恢复密钥登录，或从已登录的设备连接。",
    );
  }
  const lines = [
    outcome.made
      ? tId("已升级：新版的身份建好了，签名用的钥匙没有变。请保存新的恢复密钥（桌面下方的提示）。")
      : tId("已升级：这个身份已在另一台设备上升级过，这台设备沿用同一个身份。"),
  ];
  if (outcome.carried?.refused !== undefined) {
    lines.push(refusedLine(outcome.carried.refused));
  } else if (outcome.carried) {
    const { written, same, waiting } = outcome.carried;
    lines.push(
      same > 0
        ? tId("你在旧版写的记录，这次重签了 {written} 条，另有 {same} 条之前已经签过。", { written, same })
        : tId("你在旧版写的记录，这次重签了 {written} 条。", { written }),
      ...(waiting > 0 ? [tId("还有 {waiting} 条要等相关的人也升级后才能补上，以后每次打开会自动补。", { waiting })] : []),
    );
  }
  if (outcome.carryError !== undefined)
    lines.push(tId("旧版的记录这次没有带过来（{why}）。身份已经升级好，下次打开会再试。", { why: outcome.carryError }));
  // Chinese runs its sentences together; a language that puts a space between them says so in this empty sentence.
  return lines.join(tId("", { $ctx: "between the sentences of one message" }));
}

/** The welcome with the old identities of this browser. */
export function continuePage(olds: readonly OldEntry[], env: ContinuePageEnv): HTMLElement {
  const status = h("p", { class: "w-l id-status" });
  status.setAttribute("aria-live", "polite");
  const after = h("div", { class: "acts" });
  after.hidden = true;
  const buttons: HTMLButtonElement[] = [];

  const start = async (old: OldEntry): Promise<void> => {
    for (const b of buttons) b.disabled = true;
    status.textContent = tId("正在查本城有没有这个身份的升级记录…");
    try {
      const outcome = await env.run(old);
      status.textContent = outcomeText(outcome);
      if (outcome.state === "done") {
        // Someone with no name in the city gives one first, where a new identity does (/new, zumind 0161).
        const on = outcome.needsName ? "/new" : "/";
        after.replaceChildren(
          h("button", { class: "btn primary", onclick: () => env.go(on) }, tId("进入桌面")),
          h("button", { class: "btn", onclick: () => env.go("/passport") }, tId("去护照入城")),
        );
        after.hidden = false;
        for (const b of buttons) b.hidden = true;
        return;
      }
    } catch (err) {
      status.textContent = tId("没有升级成功：{why}", { why: messageOf(err) });
    }
    for (const b of buttons) b.disabled = false;
  };

  for (const [i, old] of olds.entries()) {
    const button = h(
      "button",
      { class: i === 0 ? "btn primary" : "btn", onclick: () => void start(old) },
      olds.length === 1 ? tId("升级到新版") : tId("以「{name}」继续", { name: labelOf(old) }),
    );
    button.dataset.old = old.id;
    buttons.push(button);
  }
  const others = [
    h("button", { class: "btn", onclick: () => env.go("/new") }, tKernel("新建身份")),
    h("button", { class: "btn", onclick: () => env.go("/receive") }, tKernel("登录")),
  ];
  buttons.push(...others);

  const first = olds[0];
  return h(
    "div",
    { class: "welcome" },
    h(
      "div",
      { class: "inner" },
      env.mark && h("div", { class: "mark" }, env.mark),
      h("h2", {}, tId("升级你的身份")),
      h(
        "p",
        { class: "w-l" },
        olds.length === 1 && first
          ? tId("这台设备上有旧版的身份「{name}」。升级后你在新版里还是同一个人。", { name: labelOf(first) })
          : tId("这台设备上有 {n} 个旧版的身份。选一个继续：一台设备一次只有一个身份，其余的可以在别的设备上升级，或者在这里退出后再来。", {
              n: olds.length,
            }),
      ),
      terms(),
      h("div", { class: "acts id-olds" }, ...buttons.slice(0, olds.length)),
      h("div", { class: "acts" }, ...others),
      status,
      after,
    ),
  );
}

/**
 * Why the person's V0.2 records were not signed again: the city could not
 * take this device's key as the old identity's (packages/upgrade
 * `LinkRefusal`). The new identity stands all the same; the person is told
 * what to do, and the code is shown for whoever helps them.
 */
function refusedLine(code: string): string {
  if (code === "key-not-current")
    return tId(
      "这台设备上的旧钥匙已经不是这个旧身份现在用的那一把（在别的设备上换过钥匙）。旧版的记录没有重签；请在换过钥匙的那台设备上升级。",
    );
  if (code === "no-did-log")
    return tId(
      "本城从旧版带过来的数据里找不到这个身份的身份日志，所以没能把新身份和旧身份连上，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：{code}",
      { code },
    );
  if (code === "did-log-invalid" || code === "did-log-forked" || code === "did-deactivated")
    return tId("这个旧身份的身份日志没有通过核对，所以没能连上，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：{code}", {
      code,
    });
  return tId("连接新旧身份的那条声明没有通过本城的核对，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：{code}", {
    code,
  });
}
