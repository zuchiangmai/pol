// 建议: the long pauses of the episode, accepted or skipped one by one or all at once, and the rule that finds them.

import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { Denoise, EpisodeDraft } from "../model.ts";
import { PAUSE_KEEP_CHOICES, PAUSE_MIN_CHOICES, PAUSE_RULE, type PauseSuggestion } from "../pauses.ts";
import { type PodcastProps, stamp } from "./face.ts";
import { noiseKey } from "./noise.ts";
import { Seg } from "./sheets.tsx";

/** Seconds with one decimal, as the list and the rule say them. */
const secs = (ms: number): string => (ms / 1000).toFixed(1).replace(/\.0$/, "");

export function Suggest(
  props: PodcastProps & {
    draft: EpisodeDraft;
    /** Undefined while the tracks are being read. */
    suggestions: readonly PauseSuggestion[] | undefined;
    /** Long pauses found and skipped: handled, though no longer listed. */
    skipped: number;
    /** Keeps the keys (⌘Z) working after a button that turns disabled. */
    keep: () => void;
    focus: string | null;
    onFocus: (s: PauseSuggestion) => void;
  },
): ReactNode {
  const { draft, suggestions, skipped, keep, focus, onFocus, t, edit, setFields, setDenoise, useNoise, toast } = props;
  const noise = useNoise((n) => n);
  const level: Denoise = draft.sound?.denoise ?? "off";
  const [ruleOpen, setRuleOpen] = useState(false);
  const rule = draft.pauseRule ?? PAUSE_RULE;
  const save = (p: Promise<unknown>): void => {
    p.catch((err) => toast(err instanceof Error ? err.message : String(err), true));
  };
  const run = (p: Promise<unknown>): void => {
    save(p);
    keep();
  };
  const open = (suggestions ?? []).filter((s) => s.state === "open");
  const done = (suggestions ?? []).length - open.length + skipped;
  const found = (suggestions ?? []).length + skipped;
  const hasVoice = draft.assets.some((a) => a.kind === "voice");

  const ruleLine = (
    <p className="pc-muted pc-small">
      {t("长停顿：所有人都没说话，超过 {s} 秒。", { s: secs(rule.minMs) })}{" "}
      <button type="button" className="pc-text pc-link" onClick={() => setRuleOpen(true)}>
        {t("修改")}
      </button>
    </p>
  );

  return (
    <div className="pc-suggest">
      {!hasVoice ? (
        <p className="pc-muted pc-small">{t("还没有录音。")}</p>
      ) : suggestions === undefined ? (
        <p className="pc-muted pc-small">{t("正在读取音频…")}</p>
      ) : found === 0 ? (
        <p className="pc-small">{t("没有找到长停顿。")}</p>
      ) : (
        <>
          <div>
            <p className="pc-small">{t("找到 {n} 处长停顿，已处理 {m} 处。", { n: found, m: done })}</p>
            <div className="pc-row-actions">
              <Button
                variant="primary"
                disabled={open.length === 0}
                onClick={() => run(edit(draft.id, { op: "shorten", spans: open.map((s) => s.inner) }))}
              >
                {t("全部接受")}
              </Button>
              <Button disabled={open.length === 0} onClick={() => run(edit(draft.id, { op: "skipPauses", keys: open.map((s) => s.key) }))}>
                {t("全部跳过")}
              </Button>
            </div>
          </div>
          {suggestions.length === 0 ? null : (
            <ul className="pc-mark-list pc-sug-list">
              {suggestions.map((s) => (
                <li key={s.key} className={`pc-sug${s.state === "done" ? " done" : ""}${focus === s.key ? " cur" : ""}`}>
                  <button type="button" className="pc-sug-main" onClick={() => onFocus(s)}>
                    <span className="pc-mono pc-small pc-muted">{stamp(s.atMs)}</span>
                    <span className="pc-sug-text">
                      <strong>{t("长停顿 {s} 秒", { s: secs(s.pause.toMs - s.pause.fromMs) })}</strong>
                      <span className="pc-muted pc-small">
                        {s.state === "done" ? t("已缩到 {s} 秒", { s: secs(rule.keepMs) }) : t("缩到 {s} 秒", { s: secs(rule.keepMs) })}
                      </span>
                    </span>
                  </button>
                  {s.state === "done" ? (
                    <button
                      type="button"
                      className="pc-text pc-link"
                      onClick={() => run(edit(draft.id, { op: "restore", atMs: s.atMs + Math.round(rule.keepMs / 2) }))}
                    >
                      {t("撤回")}
                    </button>
                  ) : (
                    <>
                      <Button onClick={() => run(edit(draft.id, { op: "shorten", spans: [s.inner] }))}>{t("接受")}</Button>
                      <button type="button" className="pc-text" onClick={() => run(edit(draft.id, { op: "skipPauses", keys: [s.key] }))}>
                        {t("跳过")}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {hasVoice ? ruleLine : null}
      {hasVoice ? (
        <section className="pc-sound">
          <h3 className="pc-group">{t("声音处理")}</h3>
          <div className="pc-set">
            <span>{t("降噪")}</span>
            <Seg
              label={t("降噪")}
              value={level}
              options={[
                ["off", t("关")],
                ["light", t("轻")],
                ["standard", t("标准")],
              ]}
              onChange={(v) => run(setDenoise(draft, v))}
            />
          </div>
          {level === "off"
            ? null
            : draft.assets
                .filter((a) => a.kind === "voice")
                .map((a) => {
                  const track = noise.tracks.get(noiseKey(a.cid, level));
                  const said =
                    track?.state === "done"
                      ? t("已降噪")
                      : track?.state === "working"
                        ? t("正在降噪 {p}%", { p: Math.round(track.share * 100) })
                        : track?.state === "failed"
                          ? t("没能降噪")
                          : t("等着处理");
                  return (
                    <div key={a.id} className="pc-sound-row">
                      <div className="pc-sound-head">
                        <span>{a.speaker || a.name}</span>
                        <span className="pc-muted pc-small">{said}</span>
                      </div>
                      {track?.state === "working" ? (
                        <span className="pc-bar-track">
                          <span style={{ width: `${Math.round(track.share * 100)}%` }} />
                        </span>
                      ) : null}
                    </div>
                  );
                })}
          <p className="pc-muted pc-small">
            {noise.model.state === "ready"
              ? t("降噪模型已在这台设备上，断网也能用。")
              : noise.model.state === "loading"
                ? t("正在下载降噪模型 {p}%", { p: Math.round(noise.model.share * 100) })
                : noise.model.state === "failed"
                  ? t("降噪模型没能下载，联网后选轻或标准会再试。")
                  : t("降噪模型还没下载。")}{" "}
            {t("在这台设备上处理，录音不离开设备。")}
            {level === "off" ? "" : ` ${t("处理完之前，播放和导出用原声。")}`}
          </p>
        </section>
      ) : null}
      <Sheet open={ruleOpen} onOpenChange={setRuleOpen} title={t("长停顿")} closeLabel={t("关闭")}>
        <div className="pc-set">
          <span>{t("超过")}</span>
          <Seg
            label={t("超过")}
            value={rule.minMs}
            options={PAUSE_MIN_CHOICES.map((ms) => [ms, t("{s} 秒", { s: secs(ms) })] as const)}
            onChange={(minMs) => save(setFields(draft.id, { pauseRule: { ...rule, minMs } }))}
          />
        </div>
        <div className="pc-set">
          <span>{t("缩短后留下")}</span>
          <Seg
            label={t("缩短后留下")}
            value={rule.keepMs}
            options={PAUSE_KEEP_CHOICES.filter((ms) => ms < rule.minMs).map((ms) => [ms, t("{s} 秒", { s: secs(ms) })] as const)}
            onChange={(keepMs) => save(setFields(draft.id, { pauseRule: { ...rule, keepMs } }))}
          />
        </div>
        <p className="pc-muted pc-small">{t("缩短的停顿，前后各留一半。")}</p>
      </Sheet>
    </div>
  );
}
