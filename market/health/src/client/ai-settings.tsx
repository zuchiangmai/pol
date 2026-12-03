import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { AiUsage, VerifyResult, VerifyStep } from "./ai-flow.ts";
import { checkLabel, failLabel } from "./ai-trust.tsx";
import type { Deps } from "./deps.ts";
import { Confirm, RowButton, TopBar } from "./parts.tsx";

const t = domain("health");

const stepText = (s: VerifyStep): string =>
  s === "channel" ? t("正在验证 Phala 的硬件和程序…") : s === "call" ? t("正在用该 key 加密发送探针请求…") : t("正在核对回执…");

const stepName = (s: VerifyStep): string => (s === "channel" ? t("验证 AI 服务") : s === "call" ? t("探针请求") : t("回执验证"));

/** What the private AI's data privacy rests on, as both the AI settings and the privacy notice say it. */
export const aiPrivacy = (): string[] => [
  t("你与 AI 之间的连接是端到端加密的，除了你之外，没有人能获取你与 AI 的交流内容。"),
  t("这套隐私架构有一个信任前提：需要信任 Intel 与 NVIDIA 的证书安全。"),
  t("因为 Web 版本的限制，目前 GPU 证据经 PhysiMind 后端转给 NVIDIA 核验，PhysiMind 可以看到你的 IP（但无法与任何其他数据关联）。"),
  t("另外，端到端加密认证时需要不定期访问 Intel 证书服务和 Base 链节点，它们也可以看到你的 IP。"),
  t("PhysiMind 的服务器看不到报告、提问和回答。"),
];

/** The private AI settings: the key (verified before it is saved) and how data stays private. */
export function AiSettings({ deps, db, back }: { deps: Deps; db: boolean; back: () => void }) {
  const [has, setHas] = useState<{ model: string } | null | undefined>(undefined);
  const [shared, setShared] = useState(false);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [step, setStep] = useState<VerifyStep | null>(null);
  const [failed, setFailed] = useState<Extract<VerifyResult, { ok: false }> | null>(null);
  const load = useCallback(async () => {
    const k = await deps.ai.key().catch(() => null);
    setHas(k ? { model: k.model } : null);
    setShared(await deps.ai.hasShared().catch(() => false));
    setUsage(await deps.ai.usage());
  }, [deps]);
  useEffect(() => {
    if (db) void load();
  }, [db, load]);

  const save = async () => {
    setFailed(null);
    const r = await deps.ai.saveKey(draft, setStep).finally(() => setStep(null));
    if (!r.ok) return setFailed(r);
    setDraft("");
    setEditing(false);
    deps.shell.toast(t("key 已验证并保存"));
    await load();
  };
  const [asking, setAsking] = useState(false);
  const remove = async () => {
    await deps.ai.removeKey();
    deps.shell.toast(t("key 已删除"));
    await load();
  };
  const busy = step !== null;
  const showForm = has === null || editing;

  return (
    <div className="h-page h-ai">
      <TopBar title={t("隐私 AI")} back="page" onBack={back} />
      <p className="h-help h-ai-intro">{t("你的数据由密码学证明保护隐私，确保除你自己之外的任何一方都无法获取。")}</p>
      <Confirm
        open={asking}
        onOpenChange={setAsking}
        title={t("删除 Phala API key？")}
        description={t("删除后要重新填写 key 才能使用隐私 AI。Phala 账户里的这个 key 不会被删除，不再使用的话请到 Phala 控制台停用。")}
        cancelLabel={t("取消")}
        actionLabel={t("删除")}
        danger
        onAction={() => {
          setAsking(false);
          void remove();
        }}
      />
      <section className="h-card">
        <h2>{t("Phala API key")}</h2>
        {has === null && shared ? (
          <p className="h-help">{t("你正在使用 PhysiMind 提供的免费额度。为了稳定的体验，请填写你自己的 Phala API key。")}</p>
        ) : null}
        {has ? (
          <p className="h-ai-key" data-on="">
            {t("已设置 ✓ · Phala")}
          </p>
        ) : null}
        {showForm ? (
          <>
            <details className="h-ai-how" open={!has}>
              <summary>{t("怎么获得 Phala API key")}</summary>
              <ol>
                <li>
                  {t("在 Phala Cloud 注册账号：")}
                  <a href="https://cloud.phala.com" target="_blank" rel="noopener noreferrer">
                    cloud.phala.com
                  </a>
                </li>
                <li>
                  {t("打开 Billing 页面，点「Top up」充值：")}
                  <a href="https://cloud.phala.com/billing" target="_blank" rel="noopener noreferrer">
                    cloud.phala.com/billing
                  </a>
                </li>
                <li>
                  {t("打开 AI Keys 页面创建 API key，复制后粘贴到下面：")}
                  <a href="https://cloud.phala.com/ai-keys" target="_blank" rel="noopener noreferrer">
                    cloud.phala.com/ai-keys
                  </a>
                </li>
              </ol>
            </details>
            <Input
              label={t("Phala API key")}
              type="password"
              autoComplete="off"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={busy}
            />
            <div className="h-actions">
              <Button variant="primary" disabled={busy || draft.trim().length < 8} onClick={() => void save()}>
                {t("验证并保存")}
              </Button>
              {has ? (
                <Button variant="ghost" disabled={busy} onClick={() => (setEditing(false), setDraft(""), setFailed(null))}>
                  {t("取消")}
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <div className="h-actions">
            <Button onClick={() => setEditing(true)}>{t("更换 key")}</Button>
            <Button variant="ghost" onClick={() => setAsking(true)}>
              {t("删除 key")}
            </Button>
          </div>
        )}
        {step ? (
          <p className="h-help" role="status">
            {stepText(step)}
          </p>
        ) : null}
        {failed ? (
          <div role="alert">
            <p className="h-warn">
              {failed.step === "save"
                ? t("key 已通过验证，但没能存进这台设备：{why}", { why: failed.detail })
                : t("「{step}」未通过，key 未保存：{why}", { step: stepName(failed.step), why: failLabel(failed.code) })}
            </p>
            {failed.checks
              .filter((c) => c.status === "fail")
              .map((c) => (
                <p className="h-help" key={`${c.id}-${c.detail ?? ""}`}>
                  {checkLabel(c.id)}
                  {c.detail ? ` · ${c.detail}` : ""}
                </p>
              ))}
            {failed.detail && failed.step !== "save" ? <p className="h-help">{failed.detail}</p> : null}
          </div>
        ) : null}
      </section>
      <ul className="h-rows">
        <li>
          <RowButton icon={<ShieldCheck />} label={t("AI 安全验证")} value={t("查看")} onClick={() => deps.shell.go("health/ai/trust")} />
        </li>
      </ul>
      {usage && usage.calls ? (
        <p className="h-help">
          {t("本月在这台设备上：{calls} 次调用，{tokens} token，约 ${cost}", {
            calls: usage.calls,
            tokens: usage.prompt + usage.completion,
            cost: usage.cost.toFixed(3),
          })}
        </p>
      ) : null}
      <section className="h-card">
        <h2>{t("关于数据隐私")}</h2>
        <ul className="h-ai-list">
          {aiPrivacy().map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
