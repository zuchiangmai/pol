import { fillWords, refusal, type WordValues } from "@pol/contract/refusal";
import { PodArchiveError, parsePodArchive } from "@pol/pod";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { bootL10n } from "../src/locale/l10n/load.ts";
import { sayError, sentence } from "../src/said/index.ts";
import { applyLanguages } from "../src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

beforeAll(async () => {
  await bootL10n();
});

afterAll(async () => {
  await applyLanguages(["en"]);
});

type Row = readonly [app: string, s: string, hans: string, values?: WordValues];

const MESSAGES: readonly Row[] = [
  ["local", "Nearby transfer supports only sending and receiving.", "同网只有收和递两种。"],
  ["local", "Invalid Nearby topic.", "这不是一个同网的话题。"],
  ["local", "This app does not have permission to communicate with nearby devices.", "这个应用没有和附近的设备收发的授权。"],
  ["local", "Nearby transfer has stopped.", "同网已经停了。"],
  ["local", "Sign in with an identity first.", "要先有身份。"],
  ["local", "This page is not inside any city.", "这一页不在任何一座城里。"],
  [
    "local",
    "Too many devices on this network are using Nearby right now. Try again shortly.",
    "这个网络上打开同网的设备太多了，请稍后再试。",
  ],
  ["local", "Passcode must be four digits and location must be a grid cell.", "口令是四位数字，位置是一个格子。"],
  ["local", "Nearby session is closed.", "同网已经关了。"],
  ["local", "The other device is no longer available.", "对方已经不在了。"],
  ["local", "Invalid payload for Nearby transfer.", "这不是可以递的东西。"],
  ["local", "Transfers are limited to 64 MB at a time.", "一次最多递 64 MB。"],
  ["local", "The Nearby component failed to load.", "同网的组件没有载入。"],
  ["pol-vault", "Not a valid .car or JSON archive.", "这不是有效的 .car 或 JSON 归档文件。"],
  ["pol-vault", "Unrecognized archive format.", "归档文件格式无法识别。"],
  ["pol-vault", "Unsupported Vault archive or pol/records file.", "这不是受支持的数据舱归档或 pol/records 文件。"],
  ["pol-vault", "Archive file is empty.", "归档文件为空。"],
  ["pol-vault", "Not a valid record.", "不是一条记录。"],
  ["pol-vault", "Missing signed record header.", "缺少签名记录头。"],
  ["pol-vault", "Record header is not valid base64.", "记录头不是有效的 base64。"],
  ["pol-vault", "Invalid record header format.", "记录头格式不合法。"],
  ["pol-vault", "Record digest does not match its content.", "记录指纹与内容不符。"],
  ["pol-vault", "A tombstone record must not include a body.", "删除记录不应携带正文。"],
  ["pol-vault", "Record body is not valid base64.", "正文不是有效的 base64。"],
  ["pol-vault", "Record body does not match the header digest.", "正文与记录头指纹不匹配。"],
  ["pol-vault", "Record body is not a valid map.", "正文不是有效的映射结构。"],
  ["pol-vault", "A record block referenced by the manifest is missing.", "清单引用的记录块缺失。"],
  ["pol-vault", "Invalid Zu record header.", "不是合法的 Zu 记录头。"],
  ["pol-vault", "Record header canonical encoding does not match its CID.", "记录头的规范编码与 CID 不一致。"],
  ["pol-vault", "Record body does not match the header CID.", "正文与记录头 CID 不一致。"],
  ["pol-vault", "Invalid record body structure.", "正文结构无效。"],
  ["pol-vault", "Local data bundle is corrupted.", "本机数据包格式损坏。"],
  [
    "pol-vault",
    "This archive contains passphrase-encrypted local data. Enter the passphrase to restore.",
    "此归档包含口令加密的本机数据，请输入口令以恢复。",
  ],
  ["pol-vault", "Missing passphrase salt in the local data bundle.", "本机数据包的口令盐值缺失。"],
  ["pol-vault", "Invalid ciphertext length in the local data bundle.", "本机数据密文长度无效。"],
  ["pol-vault", "Incorrect passphrase.", "本机数据解密口令不正确。"],
  [
    "pol-vault",
    "No identity key is unlocked on this device to open self-key encrypted local data.",
    "当前设备未打开身份密钥，暂无法解开 self-key 封装的本机数据。",
  ],
  [
    "pol-vault",
    "Local disk sync is not supported in this browser. Use .car import and export.",
    "当前浏览器不支持本机磁盘直连，请使用 .car 导入与导出。",
  ],
  ["pol-vault", "Disk read/write permission was not granted.", "未授予磁盘读写权限。"],
  ["pol-vault", "Attachment bytes do not match the CID hash.", "附件内容与 CID 哈希不一致。"],
  ["pol-vault", "No identity is unlocked on this device.", "这台设备上还没有打开身份。"],
  ["pol-vault", "CAR archive verification failed: {why}", "CAR 归档校验失败：{why}", { why: "bad CID" }],
  ["pol-vault", "Vault archive manifest version {v} is not supported.", "不支持第 {v} 版数据舱归档清单。", { v: 9 }],
  [
    "pol-vault",
    "Cannot decrypt local space “{space}” with the current identity key (it may have been sealed by another identity).",
    "无法用当前身份密钥解开本机空间「{space}」（可能由其他身份钥匙封装）。",
    { space: "post/draft" },
  ],
  ["pol-vault", "Local space “{space}” is not enabled on this device.", "当前设备未启用本机空间「{space}」。", { space: "health/body" }],
  ["log", "Unrecognized signer or recipient identity.", "签名者或收件人不是认得的身份。"],
  ["log", "Invalid record type or key.", "类型或键写得不对。"],
  ["log", "Invalid previous record reference.", "它跟着的记录写得不对。"],
  ["log", "Signature verification failed.", "签名对不上。"],
  ["log", "Signing key does not belong to the signer.", "签名的钥匙不是签名者的钥匙。"],
  ["log", "Timestamp is not newer than the record it follows.", "时间不晚于它跟着的记录。"],
  ["log", "Body does not match its digest.", "正文和它的指纹对不上。"],
  ["log", "Signer identity could not be resolved.", "签名者的身份查不到。"],
  [
    "log",
    "This file uses format version {v}; only version {supported} is supported.",
    "这个文件是第 {v} 版的格式，这里只认第 {supported} 版。",
    { v: 9, supported: 1 },
  ],
  ["os", "File is too large (up to {mb} MB).", "文件太大：最多 {mb} MB。", { mb: 25 }],
  ["pol-services", "Enter a valid http:// or https:// address.", "请输入有效的 http:// 或 https:// 接口地址"],
  ["pol-services", "Enter a model name.", "请填写模型名称"],
];

const HAN = /\p{Script=Han}/u;

const read = (app: string, s: string, values?: WordValues): string => String((sayError(app, refusal(s, values)) as Error).message);

test("each message pol makes reads its Chinese in Simplified Chinese and in Traditional Chinese", async () => {
  await applyLanguages(["zh-Hans"]);
  expect(MESSAGES.map(([app, s, , values]) => read(app, s, values))).toEqual(MESSAGES.map(([, , hans, values]) => fillWords(hans, values)));
  await applyLanguages(["zh-Hant"]);
  expect(MESSAGES.filter(([app, s, , values]) => !HAN.test(read(app, s, values))).map(([, s]) => s)).toEqual([]);
});

test("each message pol makes reads as its source in English, and in a language with no translation of it", async () => {
  for (const lang of ["en", "ko"]) {
    await applyLanguages([lang]);
    expect(MESSAGES.map(([app, s, , values]) => read(app, s, values))).toEqual(MESSAGES.map(([, s, , values]) => fillWords(s, values)));
  }
});

test("an archive that is empty, or not an archive, is refused in the person's words", async () => {
  const refused = (bytes: Uint8Array): unknown => {
    try {
      parsePodArchive(bytes);
    } catch (err) {
      return err;
    }
    throw new Error("parsePodArchive took it");
  };
  await applyLanguages(["zh-Hans"]);
  const empty = refused(new Uint8Array());
  const junk = refused(new TextEncoder().encode("not an archive"));
  expect(empty).toBeInstanceOf(PodArchiveError);
  expect([(sayError("pol-vault", empty) as Error).message, (sayError("pol-vault", junk) as Error).message]).toEqual([
    "归档文件为空。",
    "CAR 归档校验失败：CAR header length runs past end of input",
  ]);
  await applyLanguages(["en"]);
  expect((sayError("pol-vault", refused(new TextEncoder().encode("not an archive"))) as Error).message).toBe(
    "CAR archive verification failed: CAR header length runs past end of input",
  );
});

test("the notes page's sign-in refusal is the kernel's own sentence, so it reads in every language the kernel's does", async () => {
  const said = async (lang: string): Promise<string> => {
    await applyLanguages([lang]);
    return sentence("pol-shell", "Sign in first.");
  };
  expect([await said("zh-Hans"), await said("en"), await said("ko")]).toEqual(["要先登录。", "Sign in first.", "먼저 로그인하세요."]);
});

const CARRIED: ReadonlyArray<readonly [app: string, s: string, hans: string, ko: string]> = [
  ["archive", "Transcription isn’t turned on in this city.", "本城尚未启用转写", "이 도시에서 전사를 켜지 않았습니다."],
  [
    "log",
    "Transfer in person isn’t supported yet. Use export and import instead.",
    "暂不支持当面传递，请使用导出和导入。",
    "직접 만나서 전송하는 기능은 아직 지원되지 않습니다. 대신 내보내기와 가져오기를 사용하세요.",
  ],
  [
    "pol-vault",
    "Cannot reach the city host right now. Try again when online.",
    "无法连接到本城，请联网后再试。",
    "Cannot reach the city host right now. Try again when online.",
  ],
  [
    "pol-vault",
    "Cannot read the signer’s key right now. Connect to the internet and try again.",
    "现在读不到签名者的钥匙，联网后再试一次。",
    "Cannot read the signer’s key right now. Connect to the internet and try again.",
  ],
  [
    "podcast",
    "Audio chunk is missing on this device. Start transcription again.",
    "转写音频分片已丢失，请重新转写",
    "Audio chunk is missing on this device. Start transcription again.",
  ],
  ["podcast", "Missing audio chunk.", "缺少音频分片", "Missing audio chunk."],
  [
    "podcast",
    "Transcription timed out. Choose Retry to continue.",
    "转写等待超时，请点击重试",
    "Transcription timed out. Choose Retry to continue.",
  ],
  [
    "podcast",
    "The transcription job expired on the host. Choose Retry to start again.",
    "转写任务已过期，请点击重试",
    "The transcription job expired on the host. Choose Retry to start again.",
  ],
];

const BOOKED = ["spaces", "events", "sola", "podcast"].map(
  (app) => [app, "This time slot is already booked.", "该时段已有安排", "이 시간대는 이미 예약되었습니다."] as const,
);

test("a booking that lost its time to another reads the kit's sentence in every app that shows it", async () => {
  const readAll = async (lang: string): Promise<string[]> => {
    await applyLanguages([lang]);
    return BOOKED.map(([app, s]) => read(app, s));
  };
  expect(await readAll("zh-Hans")).toEqual(BOOKED.map(([, , hans]) => hans));
  expect(await readAll("en")).toEqual(BOOKED.map(([, s]) => s));
  expect(await readAll("ko")).toEqual(BOOKED.map(([, , , ko]) => ko));
});

test("a message an app makes keeps every translation it had, now under its English source", async () => {
  const readAll = async (lang: string): Promise<string[]> => {
    await applyLanguages([lang]);
    return CARRIED.map(([app, s]) => read(app, s));
  };
  expect(await readAll("zh-Hans")).toEqual(CARRIED.map(([, , hans]) => hans));
  expect(await readAll("en")).toEqual(CARRIED.map(([, s]) => s));
  expect(await readAll("ko")).toEqual(CARRIED.map(([, , , ko]) => ko));
});
