import { domain } from "../locale/i18n.ts";

const t = domain("os");
const tS = domain("pol-said");

const SAID: Record<string, () => string> = {
  太大: () => t("内容过大", { $note: "server reply: what was sent is too large and was not accepted" }),
  太忙: () => t("服务器繁忙", { $note: "server reply: the server is too busy and did not accept it" }),
  "不是 JSON": () => t("请求格式不正确"),
  要一组记录: () => t("请求应为一组记录"),
  这片花园被关了: () => t("此花园已被关闭"),
  "这片花园太大了，删掉几张图再发": () => t("花园内容过大，请删除部分图片后重新发布"),
  只有这里的居民能发网站: () =>
    t("仅此服务器所属城的居民可发布网站", {
      $note: "server reply: this server belongs to one city; only its residents can publish gardens and sites here",
    }),
  这个短名有人用了: () => t("此短名已被占用"),
  "这个短名刚放掉，过些天才能用": () => t("此短名刚被释放，暂不可用"),
  这个短名不能用: () => t("此短名不可用"),
  只有这里的居民能要短名: () =>
    t("仅此服务器所属城的居民可设置短名", {
      $note: "server reply: this server belongs to one city; only its residents can claim short names here",
    }),
  文件太大: () => t("文件过大"),
  内容和指纹对不上: () => t("内容与指纹不匹配"),
  没有人认领这个文件: () => t("没有记录引用此文件"),
  存不下了: () => t("存储空间不足"),
  "今天传得太多了，明天再传": () =>
    t("今日上传量已达上限，请明日再试", {
      $note: "server reply: one person can add only so much to event recordings and archive pictures per day",
    }),
  这台服务器放不下了: () => t("此服务器存储空间已满", { $note: "server reply: the files this server hosts have reached its total limit" }),
  文件没传完: () => t("文件上传未完成"),
  别处有新草稿: () =>
    t("其他设备上有更新的草稿", {
      $note: "server reply: the same person saved a newer draft on another device, so this one did not replace it",
    }),
  草稿的形状不对: () => t("草稿格式不正确"),
  不是主人刚签的: () =>
    t("请求未经所有者签名或已过期", {
      $note: "server reply: the record that saves or reads the draft was not just signed by this garden's owner",
    }),
  要主人的开户记录和一份草稿: () => t("需要所有者的身份创建记录和草稿"),
  没有这个文件: () => t("文件不存在"),
  看不懂这个请求: () => t("无法解析请求"),
  要带着签名来: () => t("请求需要签名"),
  签名对不上: () => t("签名不匹配"),
  这次请求太旧了: () => t("请求已过期"),
  这次请求已经用过了: () => t("请求已被使用"),
  这座城还没开设计助手: () => t("本城尚未启用设计助手"),
  这座城还没开加速翻译: () => t("本城尚未启用机翻补全"),
  这座城还没开画纪念章: () => t("本城尚未启用纪念章绘制"),
  这座城还没开转写: () => t("本城尚未启用转写"),
  只有这座城的居民能用: () =>
    t("仅本城居民可用", { $note: "server reply: this city has a key set up, but the person using it is not a resident of this city" }),
  素材太多了: () => t("素材过多"),
  这台服务器没有配设计助手: () => t("此服务器未配置设计助手"),
  这台服务器的设计助手不对你开放: () => t("你无权使用此服务器的设计助手"),
  "今天排得太多了，明天再来": () => t("今日排版次数已达上限，请明日再试"),
  "这座城今天排得太多了，明天再来": () =>
    t("本城今日排版次数已达上限，请明日再试", {
      $note: "server reply: on the city's key, the whole city has used up today's design assistant requests",
    }),
  只有这座城的协调者能加速: () => t("仅本城协调者可使用机翻补全"),
  "设计助手正忙，等这一件排完": () => t("设计助手正在处理上一项，请稍候"),
  "设计助手这回没排好，再来一次": () => t("排版未成功，请重试"),
  设计助手写到字数上限还没写完: () =>
    t("回复超出长度上限，请重试", {
      $note: "server reply: the AI reached its output limit for this item before finishing, so the reply is incomplete",
    }),
  设计助手出错了: () => t("设计助手出错"),
  没有这件活: () => t("任务不存在"),
  请求不对: () => t("请求无效"),
  "这座城的 DeepSeek 钥匙不对": () => t("本城的 DeepSeek 密钥无效"),
  "这座城的 DeepSeek 账户没钱了": () => t("本城的 DeepSeek 账户余额不足"),
  "服务器上的 DeepSeek 钥匙不对": () => t("服务器的 DeepSeek 密钥无效"),
  "服务器上的 DeepSeek 账户没钱了": () => t("服务器的 DeepSeek 账户余额不足"),
  "DeepSeek 账户没钱了": () => t("DeepSeek 账户余额不足"),
  "DeepSeek 太忙了，等一会儿再来": () => t("AI 服务繁忙，请稍后重试"),
  "DeepSeek 出错了": () => t("AI 服务出错"),
  "连不上 DeepSeek": () => t("无法连接 AI 服务"),
  请求太大了: () => t("请求过大"),
  这台服务器没有接画图: () => t("此服务器未配置绘图服务"),
  这台服务器的画图不对你开放: () => t("你无权使用此服务器的绘图服务"),
  只有这座城的居民能画纪念章: () => t("仅本城居民可绘制纪念章"),
  "今天画得太多了，明天再来": () => t("今日绘制次数已达上限，请明日再试"),
  "这座城今天画得太多了，明天再来": () =>
    t("本城今日绘制次数已达上限，请明日再试", {
      $note: "server reply: on the city's key, the whole city has used up today's badge drawing rounds",
    }),
  "正忙，等这一轮画完": () => t("正在绘制上一轮，请稍候"),
  "这座城的 OpenRouter 钥匙不对": () => t("本城的 OpenRouter 密钥无效"),
  "这座城的 OpenRouter 账户没钱了": () => t("本城的 OpenRouter 账户余额不足"),
  "服务器上的 OpenRouter 钥匙不对": () => t("服务器的 OpenRouter 密钥无效"),
  "服务器上的 OpenRouter 账户没钱了": () => t("服务器的 OpenRouter 账户余额不足"),
  "OpenRouter 账户没钱了": () => t("OpenRouter 账户余额不足"),
  "这张图被拦下了，换个说法": () => t("图片未通过内容审核，请修改描述"),
  "OpenRouter 不让这个账户用这个模型": () => t("OpenRouter 账户无权使用此模型"),
  "画图的模型太忙了，等一会儿再来": () => t("绘图服务繁忙，请稍后重试"),
  画图出错了: () => t("绘图出错"),
  "连不上 OpenRouter": () => t("无法连接 OpenRouter"),
  "这回没画出来，再来一次": () => t("绘制未成功，请重试"),
  "这台服务器不落盘，存不了钥匙": () => t("此服务器未启用持久存储，无法保存密钥"),
  这台服务器还不认得这座城: () => t("此服务器尚无本城的记录"),
  只有协调者能配钥匙: () => t("仅协调者可配置密钥"),
  钥匙的样子不对: () => t("密钥格式不正确"),
  这台服务器没有配转写: () => t("此服务器未配置转写服务"),
  这台服务器的转写不对你开放: () => t("你无权使用此服务器的转写服务"),
  "今天转得太多了，明天再来": () => t("今日转写用量已达上限，请明日再试"),
  "这座城今天转得太多了，明天再来": () =>
    t("本城今日转写用量已达上限，请明日再试", {
      $note: "server reply: on the city's key, the whole city has used up today's transcription keys",
    }),
  "这座城的 Soniox 钥匙不对": () => t("本城的 Soniox 密钥无效"),
  "这座城的 Soniox 账户没钱了": () => t("本城的 Soniox 账户余额不足"),
  "服务器上的 Soniox 钥匙不对": () => t("服务器的 Soniox 密钥无效"),
  "服务器上的 Soniox 账户没钱了": () => t("服务器的 Soniox 账户余额不足"),
  "Soniox 账户没钱了": () => t("Soniox 账户余额不足"),
  "Soniox 太忙了": () => t("转写服务繁忙，请稍后重试"),
  "Soniox 出错了": () => t("转写服务出错"),
  "连不上 Soniox": () => t("无法连接转写服务"),
  "Soniox 没给钥匙": () => t("未能获取转写凭证"),
  录音文件不在这台服务器上: () => t("此服务器上未找到该录音的文件"),
  "只有录的人、这一场的主办和记录员、城的协调者能补转写": () => t("仅录制者、本场主办、记录员和本城协调者可补转写"),
  "正在补转写，等这一件转完": () => t("补转写正在进行，请稍候"),
  "Soniox 没转出来": () => t("转写失败，请重试"),
  "只有录的人、这一场的主办和记录员、城的协调者能翻译": () => t("仅录制者、本场主办、记录员和本城协调者可翻译"),
  "只有协调者能连 Social Layer": () => t("仅协调者可连接 Social Layer"),
  只有主办和能审的人能重试: () => t("仅主办和审核者可重试"),
  邮箱的样子不对: () => t("邮箱格式不正确"),
  验证码的样子不对: () => t("验证码格式不正确"),
  "这台服务器不落盘，连不了 Social Layer": () => t("此服务器未启用持久存储，无法连接 Social Layer"),
  "连不上 Social Layer": () => t("无法连接 Social Layer"),
  要一座城: () => t("请先选择一座城"),
  只有能审的人能开自动收入: () => t("仅审核者可开启自动收入"),
  通行凭证已过期: () => t("访问令牌已过期"),
  "此服务器不保存数据，无法统计": () => t("此服务器未启用持久存储，无法使用回声"),
  回声仅限本城协调者使用: () => t("仅本城协调者可使用回声"),
  "此服务器上没有本场活动，或本场不属于这座城": () => t("此服务器没有该活动，或该活动不属于本城"),
  仅限持链接者的活动不统计: () => t("仅限持链接者的活动不统计"),
  本场正在统计: () => t("本场正在统计"),
  没有这项任务: () => t("任务不存在"),
  统计失败: () => t("统计失败"),
  未配置钥匙: () => t("未配置密钥"),
  "仅支持最近 84 天": () => t("仅支持查询最近 84 天"),
  已达本场上限: () => t("已达本场上限"),
  本月次数已用尽: () => t("本月次数已用完"),
  额度已用尽: () => t("额度已用完"),
  此钥匙无权使用该接口: () => t("此密钥无权调用该接口"),
  "Just One API 钥匙无效": () => t("Just One API 密钥无效"),
  "Just One API 账户余额不足": () => t("Just One API 账户余额不足"),
  采集失败: () => t("采集失败"),
  网页搜索失败: () => t("网页搜索失败"),
  网页搜索的钥匙无效: () => t("网页搜索的密钥无效"),
  网页搜索的账户余额不足: () => t("网页搜索的账户余额不足"),
  已停止: () => t("已停止"),
};

/** A sentence V0.2's server said, in the person's language; one it does not know comes back as it is. */
export function said(text: unknown): string {
  const s = String(text ?? "");
  const hit = Object.hasOwn(SAID, s) ? SAID[s] : undefined;
  if (hit) return hit();
  const sl = /^Social Layer 没收：(.*)$/.exec(s);
  if (sl) return t("Social Layer 拒绝接收：{said}", { said: sl[1] });
  const kw = /^这座城的 (.+) (余额用完了|钥匙不对)$/.exec(s);
  if (kw) {
    const raw = kw[1] ?? "";
    const name = raw === "博查" ? t("博查", { $ctx: "Vendor name: Bocha Search API" }) : raw;
    return kw[2] === "钥匙不对"
      ? t("本城的 {name} API 密钥无效", { name: name.replace(/ API$/, "") })
      : t("本城的 {name} 余额已用完", { name, $note: "name is the provider (DeepSeek, Just One API, …)" });
  }
  const m = /^(.+)（(\d{3})）$/.exec(s);
  const head = m?.[1];
  const mHit = head && Object.hasOwn(SAID, head) ? SAID[head] : undefined;
  if (m && mHit) {
    return t("{why}（{code}）", { why: mHit(), code: m[2], $note: "a sentence from the server, followed by the HTTP status code" });
  }
  const logVer = /^这个文件是第 (.+) 版的格式，这里只认第 (.+) 版。$/.exec(s);
  if (logVer) return tS("这个文件是第 {v} 版的格式，这里只认第 {supported} 版。", { v: logVer[1], supported: logVer[2] });
  const carErr = /^CAR 归档校验失败：(.*)$/.exec(s);
  if (carErr) {
    const inner = carErr[1] ?? "";
    const why = said(inner);
    return tS("CAR 归档校验失败：{why}", { why: why !== inner ? why : t(inner) });
  }
  const podVer = /^不支持第 (.+) 版数据舱归档清单。$/.exec(s);
  if (podVer) return tS("不支持第 {v} 版数据舱归档清单。", { v: podVer[1] });
  const spaceKey = /^无法用当前身份密钥解开本机空间「(.+)」（可能由其他身份钥匙封装）。$/.exec(s);
  if (spaceKey) return tS("无法用当前身份密钥解开本机空间「{space}」（可能由其他身份钥匙封装）。", { space: spaceKey[1] });
  const spaceOff = /^当前设备未启用本机空间「(.+)」。$/.exec(s);
  if (spaceOff) return tS("当前设备未启用本机空间「{space}」。", { space: spaceOff[1] });
  const fileBig = /^文件太大：最多 (.+) MB。$/.exec(s);
  if (fileBig) return tS("文件太大：最多 {mb} MB。", { mb: fileBig[1] });
  const needSvc = /^需要本城提供「(.+)」服务。$/.exec(s);
  if (needSvc) return tS("需要本城提供「{service}」服务。", { service: t(needSvc[1] ?? "") });
  return s;
}
