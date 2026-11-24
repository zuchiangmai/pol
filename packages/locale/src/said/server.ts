/* 服务器（server/）回的话：出错时回 {"err": "中文的一句"}。认得的换成人选的语言，认不得的原样给。
   server/ 里加了新的一句，这里跟着加一行；带状态码的（「DeepSeek 出错了（500）」）先认前半句，码照原样接在后面。
   键是服务器的原话，所以每行都带 l10n-ignore；译文在 t() 里。只给界面上看得到的几处：运营者在本机 curl 的、查账的不在这里 */
import { domain } from "../locale/i18n.ts";

const t = domain("os");

const SAID: Record<string, () => string> = {
  /* 中继、房间 */
  太大: () => t("内容过大", { $note: "服务器的回话：发的东西太大，没收" }), // l10n-ignore
  太忙: () => t("服务器繁忙", { $note: "服务器的回话：服务器太忙，没收" }), // l10n-ignore
  "不是 JSON": () => t("请求格式不正确"), // l10n-ignore
  要一组记录: () => t("请求应为一组记录"), // l10n-ignore
  这片花园被关了: () => t("此花园已被关闭"), // l10n-ignore
  "这片花园太大了，删掉几张图再发": () => t("花园内容过大，请删除部分图片后重新发布"), // l10n-ignore
  只有这里的居民能发网站: () =>
    t("仅此服务器所属城的居民可发布网站", {
      $note: "服务器的回话：这台服务器归一座城，只有住在那座城里的人能在这里发花园、网站",
    }), // l10n-ignore
  /* 短名（server/names.py） */
  这个短名有人用了: () => t("此短名已被占用"), // l10n-ignore
  "这个短名刚放掉，过些天才能用": () => t("此短名刚被释放，暂不可用"), // l10n-ignore
  这个短名不能用: () => t("此短名不可用"), // l10n-ignore
  只有这里的居民能要短名: () =>
    t("仅此服务器所属城的居民可设置短名", {
      $note: "服务器的回话：这台服务器归一座城，只有住在那座城里的人能在这里要短名",
    }), // l10n-ignore
  /* 文件 */
  文件太大: () => t("文件过大"), // l10n-ignore
  内容和指纹对不上: () => t("内容与指纹不匹配"), // l10n-ignore
  没有人认领这个文件: () => t("没有记录引用此文件"), // l10n-ignore
  存不下了: () => t("存储空间不足"), // l10n-ignore
  "今天传得太多了，明天再传": () =>
    t("今日上传量已达上限，请明日再试", { $note: "服务器的回话：一个人一天往活动录音、档案馆图片里放的有个上限" }), // l10n-ignore
  这台服务器放不下了: () => t("此服务器存储空间已满", { $note: "服务器的回话：整台服务器托管的文件合起来到了上限" }), // l10n-ignore
  文件没传完: () => t("文件上传未完成"), // l10n-ignore
  /* 花园的草稿 */
  别处有新草稿: () => t("其他设备上有更新的草稿", { $note: "服务器的回话：同一个人在另一台设备上存过更新的草稿，这边的没盖过去" }), // l10n-ignore
  草稿的形状不对: () => t("草稿格式不正确"), // l10n-ignore
  不是主人刚签的: () => t("请求未经所有者签名或已过期", { $note: "服务器的回话：存、取草稿的那一条不是这个花园的主人刚签的" }), // l10n-ignore
  要主人的开户记录和一份草稿: () => t("需要所有者的身份创建记录和草稿"), // l10n-ignore
  没有这个文件: () => t("文件不存在"), // l10n-ignore
  /* 带签名的请求：设计助手、转写、城的钥匙 */
  看不懂这个请求: () => t("无法解析请求"), // l10n-ignore
  要带着签名来: () => t("请求需要签名"), // l10n-ignore
  签名对不上: () => t("签名不匹配"), // l10n-ignore
  这次请求太旧了: () => t("请求已过期"), // l10n-ignore
  这次请求已经用过了: () => t("请求已被使用"), // l10n-ignore
  /* 城还没配钥匙（请求里写了城）：和页面上那一行（lib/city-off.js）说的是同一件事 */
  这座城还没开设计助手: () => t("本城尚未启用设计助手"), // l10n-ignore
  这座城还没开加速翻译: () => t("本城尚未启用机翻补全"), // l10n-ignore
  这座城还没开画纪念章: () => t("本城尚未启用纪念章绘制"), // l10n-ignore
  这座城还没开转写: () => t("本城尚未启用转写"), // l10n-ignore
  只有这座城的居民能用: () => t("仅本城居民可用", { $note: "服务器的回话：这座城配了钥匙，但来用的人不是这座城的居民" }), // l10n-ignore
  /* 设计助手 */
  素材太多了: () => t("素材过多"), // l10n-ignore
  这台服务器没有配设计助手: () => t("此服务器未配置设计助手"), // l10n-ignore
  这台服务器的设计助手不对你开放: () => t("你无权使用此服务器的设计助手"), // l10n-ignore
  "今天排得太多了，明天再来": () => t("今日排版次数已达上限，请明日再试"), // l10n-ignore
  "这座城今天排得太多了，明天再来": () =>
    t("本城今日排版次数已达上限，请明日再试", { $note: "服务器的回话：用城的钥匙，整座城一天的设计助手次数用完了" }), // l10n-ignore
  只有这座城的协调者能加速: () => t("仅本城协调者可使用机翻补全"), // l10n-ignore
  "设计助手正忙，等这一件排完": () => t("设计助手正在处理上一项，请稍候"), // l10n-ignore
  "设计助手这回没排好，再来一次": () => t("排版未成功，请重试"), // l10n-ignore
  设计助手写到字数上限还没写完: () =>
    t("回复超出长度上限，请重试", { $note: "服务器的回话：AI 写到这一件的输出上限还没写完，回的内容不完整" }), // l10n-ignore
  设计助手出错了: () => t("设计助手出错"), // l10n-ignore
  /* AI、转写的活（server/ai.py、server/stt.py） */
  没有这件活: () => t("任务不存在"), // l10n-ignore
  请求不对: () => t("请求无效"), // l10n-ignore
  /* 钥匙不对、没钱了：用的是城的钥匙说「这座城的」，服务器的说「服务器上的」。不带前缀的「… 账户没钱了」是旧的服务器说的 */
  "这座城的 DeepSeek 钥匙不对": () => t("本城的 DeepSeek 密钥无效"), // l10n-ignore
  "这座城的 DeepSeek 账户没钱了": () => t("本城的 DeepSeek 账户余额不足"), // l10n-ignore
  "服务器上的 DeepSeek 钥匙不对": () => t("服务器的 DeepSeek 密钥无效"), // l10n-ignore
  "服务器上的 DeepSeek 账户没钱了": () => t("服务器的 DeepSeek 账户余额不足"), // l10n-ignore
  "DeepSeek 账户没钱了": () => t("DeepSeek 账户余额不足"), // l10n-ignore
  "DeepSeek 太忙了，等一会儿再来": () => t("AI 服务繁忙，请稍后重试"), // l10n-ignore
  "DeepSeek 出错了": () => t("AI 服务出错"), // l10n-ignore
  "连不上 DeepSeek": () => t("无法连接 AI 服务"), // l10n-ignore
  /* 画纪念章 */
  请求太大了: () => t("请求过大"), // l10n-ignore
  这台服务器没有接画图: () => t("此服务器未配置绘图服务"), // l10n-ignore
  这台服务器的画图不对你开放: () => t("你无权使用此服务器的绘图服务"), // l10n-ignore
  只有这座城的居民能画纪念章: () => t("仅本城居民可绘制纪念章"), // l10n-ignore
  "今天画得太多了，明天再来": () => t("今日绘制次数已达上限，请明日再试"), // l10n-ignore
  "这座城今天画得太多了，明天再来": () =>
    t("本城今日绘制次数已达上限，请明日再试", { $note: "服务器的回话：用城的钥匙，整座城一天画纪念章的轮数用完了" }), // l10n-ignore
  "正忙，等这一轮画完": () => t("正在绘制上一轮，请稍候"), // l10n-ignore
  "这座城的 OpenRouter 钥匙不对": () => t("本城的 OpenRouter 密钥无效"), // l10n-ignore
  "这座城的 OpenRouter 账户没钱了": () => t("本城的 OpenRouter 账户余额不足"), // l10n-ignore
  "服务器上的 OpenRouter 钥匙不对": () => t("服务器的 OpenRouter 密钥无效"), // l10n-ignore
  "服务器上的 OpenRouter 账户没钱了": () => t("服务器的 OpenRouter 账户余额不足"), // l10n-ignore
  "OpenRouter 账户没钱了": () => t("OpenRouter 账户余额不足"), // l10n-ignore
  "这张图被拦下了，换个说法": () => t("图片未通过内容审核，请修改描述"), // l10n-ignore
  "OpenRouter 不让这个账户用这个模型": () => t("OpenRouter 账户无权使用此模型"), // l10n-ignore
  "画图的模型太忙了，等一会儿再来": () => t("绘图服务繁忙，请稍后重试"), // l10n-ignore
  画图出错了: () => t("绘图出错"), // l10n-ignore
  "连不上 OpenRouter": () => t("无法连接 OpenRouter"), // l10n-ignore
  "这回没画出来，再来一次": () => t("绘制未成功，请重试"), // l10n-ignore
  /* 城的钥匙 */
  "这台服务器不落盘，存不了钥匙": () => t("此服务器未启用持久存储，无法保存密钥"), // l10n-ignore
  这台服务器还不认得这座城: () => t("此服务器尚无本城的记录"), // l10n-ignore
  只有协调者能配钥匙: () => t("仅协调者可配置密钥"), // l10n-ignore
  钥匙的样子不对: () => t("密钥格式不正确"), // l10n-ignore
  /* 转写 */
  这台服务器没有配转写: () => t("此服务器未配置转写服务"), // l10n-ignore
  这台服务器的转写不对你开放: () => t("你无权使用此服务器的转写服务"), // l10n-ignore
  "今天转得太多了，明天再来": () => t("今日转写用量已达上限，请明日再试"), // l10n-ignore
  "这座城今天转得太多了，明天再来": () =>
    t("本城今日转写用量已达上限，请明日再试", { $note: "服务器的回话：用城的钥匙，整座城一天要的转写钥匙用完了" }), // l10n-ignore
  "这座城的 Soniox 钥匙不对": () => t("本城的 Soniox 密钥无效"), // l10n-ignore
  "这座城的 Soniox 账户没钱了": () => t("本城的 Soniox 账户余额不足"), // l10n-ignore
  "服务器上的 Soniox 钥匙不对": () => t("服务器的 Soniox 密钥无效"), // l10n-ignore
  "服务器上的 Soniox 账户没钱了": () => t("服务器的 Soniox 账户余额不足"), // l10n-ignore
  "Soniox 账户没钱了": () => t("Soniox 账户余额不足"), // l10n-ignore
  "Soniox 太忙了": () => t("转写服务繁忙，请稍后重试"), // l10n-ignore
  "Soniox 出错了": () => t("转写服务出错"), // l10n-ignore
  "连不上 Soniox": () => t("无法连接转写服务"), // l10n-ignore
  "Soniox 没给钥匙": () => t("未能获取转写凭证"), // l10n-ignore
  /* 补转写（server/stt.py 的 /stt/file） */
  录音文件不在这台服务器上: () => t("此服务器上未找到该录音的文件"), // l10n-ignore
  "只有录的人、这一场的主办和记录员、城的协调者能补转写": () => t("仅录制者、本场主办、记录员和本城协调者可补转写"), // l10n-ignore
  "正在补转写，等这一件转完": () => t("补转写正在进行，请稍候"), // l10n-ignore
  "Soniox 没转出来": () => t("转写失败，请重试"), // l10n-ignore
  /* 转写稿的译文（server/ai.py 的 transcript） */
  "只有录的人、这一场的主办和记录员、城的协调者能翻译": () => t("仅录制者、本场主办、记录员和本城协调者可翻译"), // l10n-ignore
  /* Social Layer 的发件箱（server/sola.py） */
  "只有协调者能连 Social Layer": () => t("仅协调者可连接 Social Layer"), // l10n-ignore
  只有主办和能审的人能重试: () => t("仅主办和审核者可重试"), // l10n-ignore
  邮箱的样子不对: () => t("邮箱格式不正确"), // l10n-ignore
  验证码的样子不对: () => t("验证码格式不正确"), // l10n-ignore
  "这台服务器不落盘，连不了 Social Layer": () => t("此服务器未启用持久存储，无法连接 Social Layer"), // l10n-ignore
  "连不上 Social Layer": () => t("无法连接 Social Layer"), // l10n-ignore
  要一座城: () => t("请先选择一座城"), // l10n-ignore
  /* Social Layer 的自动收入（server/solaauto.py） */
  只有能审的人能开自动收入: () => t("仅审核者可开启自动收入"), // l10n-ignore
  /* 回声（server/echo.py） */
  通行凭证已过期: () => t("访问令牌已过期"), // l10n-ignore
  "此服务器不保存数据，无法统计": () => t("此服务器未启用持久存储，无法使用回声"), // l10n-ignore
  回声仅限本城协调者使用: () => t("仅本城协调者可使用回声"), // l10n-ignore
  "此服务器上没有本场活动，或本场不属于这座城": () => t("此服务器没有该活动，或该活动不属于本城"), // l10n-ignore
  仅限持链接者的活动不统计: () => t("仅限持链接者的活动不统计"), // l10n-ignore
  本场正在统计: () => t("本场正在统计"), // l10n-ignore
  没有这项任务: () => t("任务不存在"), // l10n-ignore
  统计失败: () => t("统计失败"), // l10n-ignore
  未配置钥匙: () => t("未配置密钥"), // l10n-ignore
  "仅支持最近 84 天": () => t("仅支持查询最近 84 天"), // l10n-ignore
  已达本场上限: () => t("已达本场上限"), // l10n-ignore
  本月次数已用尽: () => t("本月次数已用完"), // l10n-ignore
  额度已用尽: () => t("额度已用完"), // l10n-ignore
  此钥匙无权使用该接口: () => t("此密钥无权调用该接口"), // l10n-ignore
  "Just One API 钥匙无效": () => t("Just One API 密钥无效"), // l10n-ignore
  "Just One API 账户余额不足": () => t("Just One API 账户余额不足"), // l10n-ignore
  采集失败: () => t("采集失败"), // l10n-ignore
  网页搜索失败: () => t("网页搜索失败"), // l10n-ignore
  网页搜索的钥匙无效: () => t("网页搜索的密钥无效"), // l10n-ignore
  网页搜索的账户余额不足: () => t("网页搜索的账户余额不足"), // l10n-ignore
  已停止: () => t("已停止"), // l10n-ignore
};

/** A sentence V0.2's server said, in the person's language; one it does not know comes back as it is. */
export function said(text: unknown): string {
  const s = String(text ?? "");
  const hit = Object.hasOwn(SAID, s) ? SAID[s] : undefined;
  if (hit) return hit();
  /* Social Layer 没收的，后面接着那边的原话（多半是英文，照原样） */
  const sl = /^Social Layer 没收：(.*)$/.exec(s); // l10n-ignore
  if (sl) return t("Social Layer 拒绝接收：{said}", { said: sl[1] });
  /* 城的 API 密钥用不了（server/keystate.py 的 why）：动手之前就停下，说是哪一把 */
  const kw = /^这座城的 (.+) (余额用完了|钥匙不对)$/.exec(s); // l10n-ignore
  if (kw) {
    const raw = kw[1] ?? "";
    const name = raw === "博查" ? t("博查", { $ctx: "厂商的名字：博查搜索 API" }) : raw; // l10n-ignore
    return kw[2] === "钥匙不对"
      ? t("本城的 {name} API 密钥无效", { name: name.replace(/ API$/, "") })
      : t("本城的 {name} 余额已用完", { name, $note: "name 是服务商（DeepSeek、Just One API……）" }); // l10n-ignore
  }
  const m = /^(.+)（(\d{3})）$/.exec(s);
  const head = m?.[1];
  const mHit = head && Object.hasOwn(SAID, head) ? SAID[head] : undefined;
  if (m && mHit) {
    return t("{why}（{code}）", { why: mHit(), code: m[2], $note: "服务器说的一句话，后面是 HTTP 状态码" });
  }
  return s;
}
