/* 隐私说明（health/privacy，「更多」最底下「关于」一组进来）：给不懂技术的人看，数据存在哪、怎样不丢、哪些东西会经过服务器、以后的版本。不用开库。
   每一句都要和实际做法对得上（2026-11-19 核对）：
   - 记录的数据在本机加密库里（db/），不上传；备份是用户自己导出的文件；
   - 化验单识别（ocr/）在本机跑，只有第一次要下载模型；
   - 检测室结果封给本机的公钥，后端打不开；seca 报告 PDF 在后端是明文，文件名是 32 字节随机数，链接只在密封的结果里（backend/src/seca/loop.ts）；后端记着谁哪天用过哪台设备（history 表），给服务台看历史；
   - WHOOP 经后端中转，无状态、不存、不记日志；
   - pol: ForceDecks 建档时，检测室电脑把出生年月（记为当月 1 日）、性别和后端给的随机编号（ext）填进 ForceDecks，
     ForceDecks 的云端（VALD）会收到；名字填的是建档时间（yyyyMMddHHmmss）和 4 位随机字符（ForceDecks 系统实现文档 v1.0 §10，待负责人确认措辞）。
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
      ],
    ],
    [
      t("隐私保护"),
      [
        t("PhysiMind 非常重视你的隐私。"),
        t("化验单识别完全在本机完成，照片不会上传。首次使用需下载识别模型。"),
        t(
          "检测室的结果加密传送（部分 PDF 文件虽然未加密，但也通过随机的文件名让外部用户无法获取），只有你的设备能打开。检测室会记录你使用过的设备和日期，供工作人员查看。",
        ),
        t("连接 WHOOP 后，同步的数据经服务器转发，不会保存。"),
        t(
          "用 VALD ForceDecks 检测时，VALD 的云端会收到你的出生年月（记为当月 1 日）、性别和一个随机编号，不含姓名。检测时屏幕上显示的名字是建档时间加 4 位随机字符，例如 20261124200002 K7Q2。",
        ),
      ],
    ],
    [
      t("后续版本"),
      [t("后续会推出 macOS、Windows、Android 和 iOS 版。"), t("这些版本会提供 MCP 服务：AI 助手只能在你审核并允许的权限内读取健康数据。")],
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
