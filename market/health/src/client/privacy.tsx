/* 隐私说明（health/privacy，「更多」最底下「关于」一组进来；Health Connect 的「为什么要这些权限」和应用商店也链到这里）：给不懂技术的人看，数据存在哪、怎样不丢、哪些东西会经过服务器。不用开库。
   每一句都要和实际做法对得上（网页 2026-11-19 核对，原生版 2026-11-29 由 zuHealth 按其代码核对）：
   - 网页：记录的数据在本机加密库里（db/），不上传；备份是用户自己导出的文件；
   - 原生：一个 SQLCipher 文件，钥匙在 Keychain/Keystore（电脑上是钥匙串或口令），不离开设备；手机不进 iCloud/Google 备份和换机迁移；备份是用口令加密的导出文件；
   - 化验单识别（ocr/）在本机跑，模型第一次从 Hugging Face 和 GitHub 下载；扫码只读码，不留画面；
   - Apple 健康 / Health Connect 只在手机上、本人连接后读；检测室的身体成分写回（Health Connect 没有 BMI 和腰围）；断开后不读不写，已读已写的留着；
   - MCP 只在授权内读、每次读都记录；Apple 健康 / Health Connect 的数据和由它算出的结果，授权没勾就看不到；
   - 连接设备靠扫码交出账户；局域网直连加密同步，服务器只中转密封的信令；
   - 身份码第一次出示时登记账户的收件公钥（account-keys.ts，POST /h/1/key）；检测室结果封给这个公钥，后端打不开；seca 报告 PDF 在后端是明文，文件名是 32 字节随机数，链接只在密封的结果里；后端记着谁哪天用过哪台设备（history 表），给服务台看历史；
   - WHOOP 经后端中转，无状态、不存、不记日志；手机上登录完经 /health/whoop/app 回到 App；
   - pol: ForceDecks 建档时，检测室电脑把出生年月（记为当月 1 日）、性别和后端给的随机编号（ext）填进 ForceDecks，
     ForceDecks 的云端（VALD）会收到；名字填的是建档时间（yyyyMMddHHmmss）和 4 位随机字符（ForceDecks 系统实现文档 v1.0 §10）；
   - Android 版只在点「检查更新」时问 GitHub 的接口最新版本，不带任何关于本人的信息。
   做法改了，这里一起改。 */
import { domain } from "@pol/locale/words";
import type { Deps } from "./deps.ts";
import { TopBar } from "./parts.tsx";

const t = domain("health");

export function Privacy({ back }: { back: () => void }) {
  const sections: [string, string[]][] = [
    [
      t("数据存放"),
      [
        t("你记录和导入的健康数据加密保存在这个浏览器里，只在这台设备上，不会上传到云端。"),
        t("清除浏览器数据、换设备或换浏览器后，数据会丢失。请定期在「备份与换设备」里导出备份。"),
        t(
          "电脑和手机版（macOS、Windows、Linux、Android、iOS）把数据加密保存在本机的一个文件里，不上传云端。钥匙放在系统的钥匙串里（电脑上也可以改用你设的口令），只留在这台设备上。",
        ),
        t("手机版的数据不进 iCloud 或 Google 备份，换机迁移时也不会被带走。备份是你自己导出的文件，用你设的口令加密。"),
      ],
    ],
    [
      t("隐私保护"),
      [
        t("PhysiMind 非常重视你的隐私。"),
        t("化验单识别完全在本机完成，照片不会上传。首次使用需从 Hugging Face 和 GitHub 下载识别模型。"),
        t("扫码时相机只用来读码，不保存画面。"),
      ],
    ],
    [
      t("Apple 健康与 Health Connect"),
      [
        t("只在手机版上，并且要你自己开启。"),
        t("只有你在自己的一台设备上连接以后才会读取。读到的数据和你的其他数据放在一起，同样加密保存。"),
        t("检测室测出的身体成分会写回：体重、身高、BMI、体脂率、去脂体重和腰围（Health Connect 没有 BMI 和腰围两项）。"),
        t("断开连接后不会再读写数据；已经读入和写出的数据会保留。要撤销权限，请到系统的「设置」里操作。"),
        t("这些数据不会用于广告或出售，只按本页写的方式共享。"),
      ],
    ],
    [
      t("AI 助手"),
      [
        t("电脑版提供 MCP 服务：AI 助手只能在你允许的范围内读取健康数据，每次读取都有记录。"),
        t("来自 Apple 健康或 Health Connect 的数据，以及由它算出来的结果，除非你在授权时单独勾选，AI 助手都看不到。"),
      ],
    ],
    [
      t("设备之间"),
      [
        t("连接新设备时，用扫码把账户交给新设备。"),
        t("同一个局域网里的设备之间直接加密同步；服务器只转发加密过、它自己打不开的连接信号。"),
      ],
    ],
    [
      t("经过服务器的内容"),
      [
        t("第一次显示身份码时，服务器会登记你账户的收件公钥，检测结果就是用它加密的。"),
        t(
          "检测室的结果加密传送（部分 PDF 文件虽然未加密，但也通过随机的文件名让外部用户无法获取），只有你的设备能打开。检测室会记录你使用过的设备和日期，供工作人员查看。",
        ),
        t(
          "用 VALD ForceDecks 检测时，VALD 的云端会收到你的出生年月（记为当月 1 日）、性别和一个随机编号，不含姓名。检测时屏幕上显示的名字是建档时间加 4 位随机字符，例如 20261124200002 K7Q2。",
        ),
        t("连接 WHOOP 后，同步的数据经服务器转发，不会保存。在手机上连接时，登录完会经本站的一个页面回到 App。"),
        t("Android 版只在你点「检查更新」时向 GitHub 查询最新版本，不发送任何关于你的信息。"),
        t("除此之外，不会发送任何数据。"),
      ],
    ],
  ];
  return (
    <div className="h-page h-priv">
      <TopBar title={t("隐私说明")} back="page" onBack={back} />
      {sections.map(([title, lines]) => (
        <section key={title} aria-label={title}>
          <h3 className="h-sect">{title}</h3>
          <ul className="h-rows">
            {lines.map((line) => (
              <li key={line}>
                <p>{line}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
