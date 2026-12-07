import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { Denoise, EpisodeDraft } from "../model.ts";
import { PAUSE_KEEP_CHOICES, PAUSE_MIN_CHOICES, PAUSE_RULE, type PauseSuggestion } from "../pauses.ts";
import { noiseKey } from "./noise.ts";
import { Seg } from "./sheets.tsx";
import { type PodcastProps, stamp } from "./types.ts";

const secs = (ms: number): string => (ms / 1000).toFixed(1).replace(/\.0$/, "");

export function Suggest(
  props: PodcastProps & {
    draft: EpisodeDraft;
    suggestions: readonly PauseSuggestion[] | undefined;
    skipped: number;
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
      {t("Long pause: nobody speaks for more than {s} s.", { s: secs(rule.minMs) })}{" "}
      <button type="button" className="pc-text pc-link" onClick={() => setRuleOpen(true)}>
        {t("Change")}
      </button>
    </p>
  );

  return (
    <div className="pc-suggest">
      {!hasVoice ? (
        <p className="pc-muted pc-small">{t("No recordings yet.")}</p>
      ) : suggestions === undefined ? (
        <p className="pc-muted pc-small">{t("Loading audio…")}</p>
      ) : found === 0 ? (
        <p className="pc-small">{t("No long pauses found.")}</p>
      ) : (
        <>
          <div>
            <p className="pc-small">{t("Found {n} long pauses. {m} handled.", { n: found, m: done })}</p>
            <div className="pc-row-actions">
              <Button
                variant="primary"
                disabled={open.length === 0}
                onClick={() => run(edit(draft.id, { op: "shorten", spans: open.map((s) => s.inner) }))}
              >
                {t("Accept All")}
              </Button>
              <Button disabled={open.length === 0} onClick={() => run(edit(draft.id, { op: "skipPauses", keys: open.map((s) => s.key) }))}>
                {t("Skip All")}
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
                      <strong>{t("Long pause, {s} s", { s: secs(s.pause.toMs - s.pause.fromMs) })}</strong>
                      <span className="pc-muted pc-small">
                        {s.state === "done"
                          ? t("Shortened to {s} s", { s: secs(rule.keepMs) })
                          : t("Shorten to {s} s", { s: secs(rule.keepMs) })}
                      </span>
                    </span>
                  </button>
                  {s.state === "done" ? (
                    <button
                      type="button"
                      className="pc-text pc-link"
                      onClick={() => run(edit(draft.id, { op: "restore", atMs: s.atMs + Math.round(rule.keepMs / 2) }))}
                    >
                      {t("Undo", { $ctx: "restore cut suggestion" })}
                    </button>
                  ) : (
                    <>
                      <Button onClick={() => run(edit(draft.id, { op: "shorten", spans: [s.inner] }))}>{t("Accept")}</Button>
                      <button type="button" className="pc-text" onClick={() => run(edit(draft.id, { op: "skipPauses", keys: [s.key] }))}>
                        {t("Skip")}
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
          <h3 className="pc-group">{t("Sound Processing")}</h3>
          <div className="pc-set">
            <span>{t("Noise reduction")}</span>
            <Seg
              label={t("Noise reduction")}
              value={level}
              options={[
                ["off", t("Off")],
                ["light", t("Light")],
                ["standard", t("Standard")],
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
                      ? t("Noise reduced")
                      : track?.state === "working"
                        ? t("Reducing noise… {p}%", { p: Math.round(track.share * 100) })
                        : track?.state === "failed"
                          ? t("Couldn’t reduce noise")
                          : t("Waiting");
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
              ? t("The noise reduction model is on this device and works offline.")
              : noise.model.state === "loading"
                ? t("Downloading the noise reduction model… {p}%", { p: Math.round(noise.model.share * 100) })
                : noise.model.state === "failed"
                  ? t("Couldn’t download the noise reduction model. Go online and choose Light or Standard to try again.")
                  : t("The noise reduction model isn’t downloaded yet.")}{" "}
            {t("Processed on this device. Recordings never leave it.")}
            {level === "off" ? "" : ` ${t("Until processing finishes, playback and export use the original sound.")}`}
          </p>
        </section>
      ) : null}
      <Sheet open={ruleOpen} onOpenChange={setRuleOpen} title={t("Long Pauses")} closeLabel={t("Close")}>
        <div className="pc-set">
          <span>{t("Longer than")}</span>
          <Seg
            label={t("Longer than")}
            value={rule.minMs}
            options={PAUSE_MIN_CHOICES.map((ms) => [ms, t("{s} s", { s: secs(ms) })] as const)}
            onChange={(minMs) => save(setFields(draft.id, { pauseRule: { ...rule, minMs } }))}
          />
        </div>
        <div className="pc-set">
          <span>{t("Keep after shortening")}</span>
          <Seg
            label={t("Keep after shortening")}
            value={rule.keepMs}
            options={PAUSE_KEEP_CHOICES.filter((ms) => ms < rule.minMs).map((ms) => [ms, t("{s} s", { s: secs(ms) })] as const)}
            onChange={(keepMs) => save(setFields(draft.id, { pauseRule: { ...rule, keepMs } }))}
          />
        </div>
        <p className="pc-muted pc-small">{t("A shortened pause keeps half of this on each side of the cut.")}</p>
      </Sheet>
    </div>
  );
}
