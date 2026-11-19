/* 头像选择（照 Slack、GitHub 的换头像）：上面一张大的是现在选中的；下面一格格是候选——第一格是「默认」（按身份号画的那个，名片里不写头像），
   后面是同一风格、不同种子画的 11 个，选中的描一圈；「换一批」再随机 11 个；「上传照片」交给 onUpload（裁成正方形、去元数据、缩到 256×256，
   见 lib/image.js 的 squareAvatar），处理好的也先放在上面那张里。点「确定」才交给 onPick（调用的人存进草稿，不签名），「取消」、关掉都不换。
   纸挂在编辑器那一格里，跟着园地的主题配色 */
import { useEffect, useRef, useState } from "react";
import { DEFAULT_STYLE, randomSeeds } from "../../../v02/lib/avatar.ts";
import type { Card } from "../../../v02/lib/card-core.ts";
import { domain } from "../../../v02/lib/i18n.js";
import { Avatar } from "../../../v02/ui/avatar.tsx";
import { Button } from "../../../v02/ui/button.tsx";
import { Sheet } from "../../../v02/ui/sheet.tsx";

const t = domain("garden");
type Pick = Card["avatar"];
type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owner: string;
  value: Pick;
  fileUrl: (hash: string) => string;
  onPick: (avatar: Pick) => void;
  onUpload: (file: File) => Promise<Pick>;
};
const same = (a: Pick, b: Pick) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function AvatarPicker({ open, onOpenChange, owner, value, fileUrl, onPick, onUpload }: Props) {
  const [seeds, setSeeds] = useState(() => randomSeeds(11));
  const [pick, setPick] = useState<Pick>(value);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    here = useRef<HTMLSpanElement>(null);
  /* 每次打开都从现在的头像开始选 */
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept as V0.2 wrote it
  useEffect(() => {
    if (open) {
      setPick(value);
      setError("");
    }
  }, [open]);
  async function upload(file: File | undefined) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      setPick(await onUpload(file));
    } catch (e) {
      setError((e as Error).message || t("无法读取图片"));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  const choices: [Pick, string][] = [
    [undefined, t("默认", { $ctx: "头像：按身份号画的那一个，名片里不写头像" })],
    ...seeds.map((seed, i): [Pick, string] => [{ style: DEFAULT_STYLE as "notionists", seed }, t("候选 {n}", { n: i + 1, $ctx: "头像选择里的第几个候选" })]),
  ];
  return (
    <>
      <span ref={here} hidden />
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={t("选择头像")}
        closeLabel={t("关闭")}
        error={error}
        container={here.current?.closest<HTMLElement>(".dr-frame")}
        actions={
          <>
            <Button onClick={() => onOpenChange(false)}>{t("取消")}</Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (!same(pick, value)) onPick(pick);
                onOpenChange(false);
              }}
            >
              {t("确定")}
            </Button>
          </>
        }
      >
        <div className="dr-avatar-now">
          <Avatar avatar={pick} owner={owner} fileUrl={fileUrl} size={88} />
        </div>
        <div className="dr-avatar-grid" role="radiogroup" aria-label={t("候选头像")}>
          {choices.map(([c, name], i) => (
            <label key={i ? (c as { seed: string }).seed : "default"} className="dr-avatar-choice" title={name}>
              <input type="radio" name="dr-avatar" checked={same(c, pick)} aria-label={name} onChange={() => setPick(c)} />
              <Avatar avatar={c} owner={owner} fileUrl={fileUrl} size={52} />
              {i ? null : <span className="dr-avatar-tag">{name}</span>}
            </label>
          ))}
        </div>
        <div className="dr-avatar-more">
          <Button variant="ghost" onClick={() => setSeeds(randomSeeds(11))}>
            {t("换一批", { $ctx: "头像：再随机画 11 个候选" })}
          </Button>
          <label className="ui-button dr-avatar-upload" data-variant="secondary" aria-disabled={busy || undefined}>
            {busy ? t("处理中…", { $ctx: "头像：照片正在裁剪、压缩" }) : t("上传照片")}
            <input ref={input} type="file" accept="image/*" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          </label>
        </div>
      </Sheet>
    </>
  );
}
