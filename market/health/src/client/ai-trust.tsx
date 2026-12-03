import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useState } from "react";
import { AiError } from "./ai-client.ts";
import type { Deps } from "./deps.ts";
import type { AiFailCode, ChannelInfo } from "./lib/ai/protocol.ts";
import type { Check } from "./lib/ai/trust.ts";
import { TopBar } from "./parts.tsx";

const t = domain("health");

/** A check's meaning in plain words. */
export function checkLabel(id: string): string {
  switch (id) {
    case "id-1":
      return t("已确认网关运行在 Intel TDX 可信硬件里");
    case "id-2":
      return t("网关密钥已绑定在硬件证明里");
    case "id-3":
      return t("证明未过期");
    case "id-4":
      return t("已记录网关运行的程序版本");
    case "id-5a":
      return t("网关密钥来自指定的 dstack KMS");
    case "id-5b":
      return t("密钥签名链可追溯到 KMS 根");
    case "id-5c":
      return t("证明里的密钥与网关公布的一致");
    case "id-5d":
      return t("该程序版本在链上授权列表中");
    case "id-5e":
      return t("授权合约由 Phala 多签持有");
    case "id-6":
      return t("加密通道直达该网关的可信硬件");
    case "up-0":
      return t("模型节点的证据完整且未过期");
    case "up-1":
      return t("已确认模型节点运行在 TDX 硬件里，且已关闭调试模式");
    case "up-2":
      return t("模型节点的签名地址和 TLS 密钥已绑定在证明里");
    case "up-3":
      return t("网关连接的正是这台已验证的模型节点");
    case "up-4":
      return t("模型节点运行的程序在允许列表中");
    case "up-k1":
      return t("模型节点的密钥来自允许的 KMS");
    case "up-k2":
      return t("模型节点的证书链已绑定到其应用");
    case "up-k3":
      return t("Phala KMS 由 Phala 集中运营，哪些程序能取得密钥由 Phala 决定，没有链上记录");
    case "up-5":
      return t("模型节点的 GPU 已通过 NVIDIA 证明");
    case "receipt-1":
    case "receipt-2":
      return t("回执由已验证的网关密钥签名");
    case "receipt-3":
      return t("回执中的请求与发出的一致");
    case "receipt-4":
      return t("回执中的回答与收到的一致");
    case "upstream-1":
      return t("回执已记录模型节点的验证");
    case "pin":
      return t("回答来自已固定的验证节点");
    default:
      return id;
  }
}

/** Why an AI step failed, in plain words. */
export function failLabel(code: AiFailCode | "receipt"): string {
  switch (code) {
    case "network":
      return t("连不上 AI 服务，请检查网络");
    case "gateway":
    case "custody":
      return t("Phala 网关的硬件或程序未通过验证");
    case "upstream":
      return t("目前没有通过验证的模型节点，请稍后再试");
    case "auth":
      return t("key 无效或已被停用，请到 Phala 控制台检查这个 key，或换一个");
    case "quota":
      return t("这个 key 的预算已用完，或 Phala 账户余额不足；请到 Phala 控制台提高预算或充值");
    case "rate":
      return t("请求超过了这个 key 的速率限制，请过一分钟再试；常出现的话，请到 Phala 控制台调高限制");
    case "shared":
      return t("免费额度暂不可用，请稍后再试，或在「隐私 AI」里填自己的 Phala API key");
    case "session":
      return t("已固定的模型节点失效了，请重试");
    case "e2ee":
    case "receipt":
      return t("回答的加密或回执未通过验证，已丢弃");
    case "cancelled":
      return t("已取消");
    default:
      return t("AI 服务出错，请稍后重试");
  }
}

const statusText = (s: Check["status"]) => (s === "pass" ? t("通过") : s === "fail" ? t("未通过") : s === "skip" ? t("未检查") : t("说明"));

function Checks({ list }: { list: Check[] }) {
  const seen = new Map<string, Check>();
  for (const c of list) {
    const was = seen.get(c.id);
    if (!was || c.status === "fail" || (c.status === "skip" && was.status === "pass")) seen.set(c.id, c);
  }
  return (
    <ul className="h-ai-checks">
      {[...seen.values()].map((c) => (
        <li key={c.id} data-s={c.status}>
          <span className="h-ai-st">{statusText(c.status)}</span>
          <span>
            {checkLabel(c.id)}
            <small> {c.id}</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString();

/** The verification details: each check, the gateway's code and the nodes, and who is still trusted. */
export function AiTrust({ deps, back }: { deps: Deps; back: () => void }) {
  const [info, setInfo] = useState<ChannelInfo | null>(deps.ai.client.last());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<AiError | null>(null);
  const verify = async (fresh: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      setInfo(await deps.ai.client.channel(fresh));
    } catch (e) {
      setErr(e instanceof AiError ? e : new AiError("crash", String(e)));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (deps.ai.client.last()) return;
    setBusy(true);
    deps.ai.client
      .channel(false)
      .then(setInfo, (e: unknown) => setErr(e instanceof AiError ? e : new AiError("crash", String(e))))
      .finally(() => setBusy(false));
  }, [deps]);

  return (
    <div className="h-page h-ai">
      <TopBar title={t("AI 安全验证")} back="page" onBack={back} />
      <div className="h-actions">
        <Button disabled={busy} onClick={() => void verify(true)}>
          {busy ? t("正在验证 AI 服务…") : t("重新验证")}
        </Button>
      </div>
      {err ? (
        <section className="h-card" role="alert">
          <p className="h-warn">{failLabel(err.code)}</p>
          <p className="h-help h-ai-why">{err.message}</p>
          {err.checks.length ? <Checks list={err.checks} /> : null}
        </section>
      ) : null}
      {info ? (
        <>
          <section className="h-card">
            <h2>{t("Phala 网关")}</h2>
            <p className="h-help">{t("验证时间：{at}；有效至 {until}", { at: when(info.at), until: when(info.notAfter) })}</p>
            <p className="h-help h-ai-mono">
              {t("程序版本（compose-hash）：{hash}", { hash: info.composeHash })} ·{" "}
              {info.reviewed ? t("已审核") : t("未审核（链上已授权）")}
            </p>
            {info.source ? <p className="h-help h-ai-mono">{t("源码：{src}", { src: info.source })}</p> : null}
            <Checks list={info.gateway} />
          </section>
          {info.pinned.map((p) => (
            <section className="h-card" key={p.id}>
              <h2>{t("模型节点")}</h2>
              <p className="h-help h-ai-mono">{t("模型：{model}", { model: info.model })}</p>
              <p className="h-help h-ai-mono">
                {p.endpoint} · {t("有效至 {until}", { until: when(p.expiresAt) })}
              </p>
              <Checks list={p.checks} />
            </section>
          ))}
        </>
      ) : null}
      <section className="h-card">
        <h2>{t("前置信任条件：")}</h2>
        <ul className="h-ai-list">
          <li>{t("Intel 和 NVIDIA 的根证书。")}</li>
          <li>{t("Phala 的 2-of-3 多签：可以批准新的网关版本。")}</li>
          <li>{t("模型节点使用的 Phala 中心化 KMS。")}</li>
          <li>{t("环境变量的值、模型权重的来源不在证明范围内。")}</li>
        </ul>
      </section>
    </div>
  );
}
