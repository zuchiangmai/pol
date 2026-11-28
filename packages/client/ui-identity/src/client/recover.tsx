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
  const picked = useRef<{ readonly did: string; readonly key: string } | undefined>(undefined);
  const brought = useRef<string | undefined>(undefined);
  const [way, setWay] = useState<Way>("manager");
  const [sheetRead, setSheetRead] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);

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
      brought.current = undefined;
      picked.current = undefined;
      setSheetRead(false);
    }
  };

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
      {}
      <Ways way={way} onWay={setWay} t={t} />
      {}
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
