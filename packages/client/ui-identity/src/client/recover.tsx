// 使用恢复密钥登录 (/recover), the board's C (owner 2026-11-22): the key
// brought back the two ways it was kept, as 保存恢复密钥 offers them, the
// password manager first (the account and the key, as a username and a
// password so it fills them) and the 恢复单 picture beside it; then the card
// of the identity the account names, with what happens to its other devices
// said before the button (recover.ts: a new signing key here, rotated in with
// the recovery key); then the row of it being done, and 欢迎回来. The key
// stays in its field (or, read from a picture, out of the page's state), and
// is let go once used.

import type { MainProps } from "@pol/ui";
import { type ChangeEvent, type FormEvent, type ReactNode, useRef, useState } from "react";
import type { RecoverCheck } from "../recover.ts";
import { readSheet as sheetOf } from "../recovery.ts";
import { enter, Rows } from "./journey.tsx";
import { type Way, Ways } from "./keeping.tsx";
import { type Chrome, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";
import { Card, Welcome } from "./receive.tsx";

export interface RecoverFace extends Chrome, Net {
  readonly hooks: NetHooks;
  readonly check: (account: string, key: string) => RecoverCheck | undefined;
  /** The DID the account names; undefined when none has that handle. */
  readonly find: (account: string) => Promise<string | undefined>;
  /** Logs in with the recovery key; rejects with what went wrong. */
  readonly recover: (account: string, key: string) => Promise<void>;
  /** The text of the QR code in a 恢复单 picture the person chose; undefined when it holds none. */
  readonly readSheet: (file: Blob) => Promise<string | undefined>;
  readonly enter?: (address?: string) => void;
}

export type RecoverProps = MainProps<RecoverFace, "pol-identity">;

const refusal = (why: RecoverCheck, words: Words): string =>
  why === "no-key"
    ? words.kernel("请填入恢复密钥")
    : why === "bad-key"
      ? words.kernel("恢复密钥有一位字符不正确，请核对")
      : words.kernel("请填写账号");

/** Where the page is: the key brought back, the identity it is for, its being done, done. */
type Screen =
  | { readonly at: "enter" }
  | { readonly at: "found"; readonly did: string }
  | { readonly at: "doing"; readonly did: string }
  | { readonly at: "done"; readonly did: string };

function Flow(props: RecoverProps & { readonly screen: Screen; readonly setScreen: (next: Screen) => void }): ReactNode {
  const { check, find, recover, readSheet, useLink, useRegistration, need, useName, screen, setScreen, words, t } = props;
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const account = useRef<HTMLInputElement>(null);
  const key = useRef<HTMLInputElement>(null);
  /** The key a 恢复单 picture held: kept out of the page's state, as the field's is. */
  const picked = useRef<{ readonly did: string; readonly key: string } | undefined>(undefined);
  /** What was brought back, held while the person looks at whose identity it is (the form is gone then). */
  const brought = useRef<string | undefined>(undefined);
  const [way, setWay] = useState<Way>("manager");
  const [sheetRead, setSheetRead] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);

  /** What was brought back, from the way chosen. */
  const given = (): { readonly account: string; readonly key: string } =>
    way === "sheet" && picked.current
      ? { account: picked.current.did, key: picked.current.key }
      : { account: account.current?.value ?? "", key: key.current?.value ?? "" };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (unregistered) return need();
    const { account: name, key: text } = given();
    const wrong = check(name, text);
    if (wrong) return setSaid(refusal(wrong, words));
    setBusy(true);
    setSaid("");
    try {
      const did = await find(name);
      if (!did) {
        setSaid(t("找不到这个句柄的身份"));
        return;
      }
      brought.current = text;
      if (key.current) key.current.value = "";
      setScreen({ at: "found", did });
    } catch (err) {
      setSaid(t("没有找到：{why}", { why: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const login = async (did: string): Promise<void> => {
    const text = brought.current ?? "";
    setScreen({ at: "doing", did });
    try {
      await recover(did, text);
      setScreen({ at: "done", did });
    } catch (err) {
      setScreen({ at: "enter" });
      setSaid(t("没有登录成功：{why}", { why: err instanceof Error ? err.message : String(err) }));
    } finally {
      // Let go of the key once used, whichever way it went.
      brought.current = undefined;
      picked.current = undefined;
      setSheetRead(false);
    }
  };

  // A 恢复单 picture: its QR code holds the identity and the key.
  const chosen = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const text = await readSheet(file).catch(() => undefined);
    const sheet = text === undefined ? undefined : sheetOf(text);
    if (!sheet) {
      setSheetRead(false);
      return setSaid(t("这张图里没有找到恢复单的二维码。"));
    }
    picked.current = { did: sheet.did, key: sheet.key };
    setSheetRead(true);
    setSaid(t("已从恢复单读出账号和恢复密钥。"));
  };

  if (screen.at === "done")
    return (
      <Welcome
        {...props}
        did={screen.did}
        rows={[
          { id: "identity", label: t("身份"), note: t("换上了这台设备的新钥匙"), state: "done", text: t("已恢复") },
          { id: "others", label: t("其他设备"), state: "done", text: t("已退出") },
        ]}
        note={t("要在其他设备上继续用，从这台设备的「连接新设备」把它们连上。")}
      />
    );
  if (screen.at === "doing")
    return (
      <div className="jr">
        <h2 {...enter(0)}>{t("正在恢复")}</h2>
        <Rows
          rows={[
            { id: "identity", label: t("身份"), note: t("换上这台设备的新钥匙"), state: "doing", text: t("正在恢复") },
            { id: "others", label: t("其他设备"), state: "wait", text: t("等待中") },
          ]}
          label={t("恢复进度")}
          i={1}
        />
      </div>
    );
  if (screen.at === "found")
    return (
      <div className="jr">
        <h2 {...enter(0)}>{t("登录这个身份？")}</h2>
        <p {...enter(1, "muted")}>{t("你的账号对应的是：")}</p>
        <Card did={screen.did} useName={useName} t={t} i={2} />
        <p {...enter(3, "jr-note")}>{t("用恢复密钥登录后，你其他设备上的登录会退出；之后可以从这台设备再把它们连上。")}</p>
        <div className="jr-acts">
          <button className="btn primary" type="button" disabled={down} onClick={() => void login(screen.did)}>
            {needsCity(t("是我，登录"), down, words)}
          </button>
          <button
            className="link"
            type="button"
            onClick={() => {
              brought.current = undefined;
              setScreen({ at: "enter" });
            }}
          >
            {t("不是，换一个")}
          </button>
        </div>
      </div>
    );
  return (
    <form className="jr" onSubmit={(e) => void submit(e)}>
      <h2 {...enter(0)}>{t("取回你的恢复密钥")}</h2>
      <p {...enter(1, "muted")}>{t("从你当初存的地方拿出来。")}</p>
      {/* The two ways 保存恢复密钥 offers, in the same place: the key comes back the way it was kept. */}
      <Ways way={way} onWay={setWay} t={t} />
      {/* Both fields stay in the form whichever way is chosen, so the password manager finds them. */}
      <div className={way === "manager" ? "jr" : "jr jr-hidden"}>
        <input
          ref={account}
          className="id-field"
          type="text"
          name="username"
          autoComplete="username"
          placeholder={t("句柄或身份号")}
          spellCheck={false}
          aria-label={words.kernel("账号")}
          autoCapitalize="off"
        />
        <input
          ref={key}
          className="id-field"
          type="password"
          name="password"
          autoComplete="current-password"
          placeholder={words.kernel("恢复密钥")}
          spellCheck={false}
          aria-label={words.kernel("恢复密钥")}
          autoCapitalize="off"
        />
        <p className="muted">{t("点输入框，密码管理器会提示你存在这里的那一条。")}</p>
      </div>
      {way === "sheet" ? (
        <label className="kp-pick">
          <b>{sheetRead ? t("已读出，换一张") : t("选择恢复单图片")}</b>
          <span>{t("从相册或文件里选，二维码只在本机读取")}</span>
          <input type="file" accept="image/*" hidden onChange={(e) => void chosen(e)} />
        </label>
      ) : null}
      <div className="jr-acts">
        <button className="btn primary" type="submit" disabled={busy || down || (way === "sheet" && !sheetRead)}>
          {needsCity(t("继续"), down, words)}
        </button>
      </div>
      <p className="jr-said" aria-live="polite">
        {said}
      </p>
    </form>
  );
}

export function RecoverPage(props: RecoverProps): ReactNode {
  const { usePanelInfo, renderFactorySlot, back, words } = props;
  const move = usePanelInfo((info) => info.move);
  const [screenState, setScreenState] = useState<{ readonly move: number; readonly screen: Screen }>({
    move,
    screen: { at: "enter" },
  });
  const screen: Screen = screenState.move === move ? screenState.screen : { at: "enter" };
  const setScreen = (next: Screen): void => setScreenState({ move, screen: next });
  const onStepBack = screen.at === "found" ? () => setScreen({ at: "enter" }) : undefined;
  return (
    <IdentityPage
      title={words.kernel("登录")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={onStepBack}
    >
      <Flow key={move} {...props} screen={screen} setScreen={setScreen} />
    </IdentityPage>
  );
}
