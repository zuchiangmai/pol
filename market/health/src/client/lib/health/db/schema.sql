-- 個人健康數據庫 schema（SQLite >= 3.37，需 STRICT 與 FTS5 trigram）
-- 一個數據庫文件 = 一個人。打開時執行：
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;   -- 不保存在文件中，每個連接都要執行
--
-- 字段說明格式：
--   意圖   為什麼有這個字段、為什麼是這個類型 / 可空性 / 鍵
--   引用   → 本字段指向哪裡
--   被引用 ← 哪些表的哪些字段指向本字段
-- 引用種類：[FK] 外鍵約束；[邏輯] 無約束，由唯一寫入者保證；[JSON] 存在 JSON 字段內；[文件] 指向 blobs/ 目錄
-- 所有讀取方經 v_observation / v_daily 讀取，視圖中的使用不重複列出。

-- ===================================================================
-- metric：指標目錄。每種「量」一行。所有值在寫入時已換算到 unit。
-- ===================================================================
CREATE TABLE metric (
  -- 意圖：本地整數身份，使觀測每行只存 1–2 字節，而非字符串代碼
  -- 引用：無
  -- 被引用：← metric_alias.metric_id [FK]；observation.metric_id [FK]；correction.metric_id [邏輯]；
  --          daily.metric_id [邏輯]；import.meta.span 的鍵 [JSON]
  id    INTEGER PRIMARY KEY,
  -- 意圖：跨設備的全局身份（兩台設備的 id 不同）。帶命名空間：'loinc:2345-7' | 'x:room_co2' | 'user:<uuid>'
  -- 引用：無（外部標準代碼，如 LOINC）
  -- 被引用：無（同步時用它把對端的 metric_id 翻譯成本地 id）
  code  TEXT    NOT NULL UNIQUE,
  -- 意圖：顯示名兜底，用戶自建指標沒有別的名字；多語言由界面層處理
  -- 引用：無
  -- 被引用：無
  name  TEXT    NOT NULL,
  -- 意圖：規範 UCUM 單位，每個指標只有一個，寫入時換算到它，查詢永不換算；無單位為 '' 而非 NULL
  -- 引用：無
  -- 被引用：無（寫入時由換算步驟讀取，與 metric_alias.unit 的印刷單位不同）
  unit  TEXT    NOT NULL,
  -- 意圖：聚合語義，決定日歸屬、daily 的算法、value 的合法類型與 NULL 含義：
  --       instant 均值極值 | cumulative 求和 | interval 時長並集 | level 按時長加權 | none 不聚合（文本或 blob 指針）
  -- 引用：無
  -- 被引用：無（daily 重建時讀取；擦除時據 agg='none' 找出指向 blob 文件的 observation.value）
  agg   TEXT    NOT NULL CHECK (agg IN ('instant','cumulative','interval','level','none'))
) STRICT;

-- ===================================================================
-- metric_alias：別名。OCR 印刷名 / 廠商字段名 → 指標。一個 (別名, 印刷單位) 只指向一個指標。
-- ===================================================================
CREATE TABLE metric_alias (
  -- 意圖：查找鍵，存折疊後形式（大小寫、全半形、空白）；套組下的項目帶前綴，如 '尿常規/葡萄糖'，先試帶前綴再試不帶
  -- 引用：無
  -- 被引用：無
  alias     TEXT    NOT NULL,
  -- 意圖：印刷單位（已折疊），無單位為 ''。名稱與單位都對上才自動映射，避免尿糖混入血糖曲線
  -- 引用：無
  -- 被引用：無
  unit      TEXT    NOT NULL,
  -- 意圖：映射目標
  -- 引用：→ metric.id [FK]（仍有別名指向的指標不能刪除）
  -- 被引用：無
  metric_id INTEGER NOT NULL REFERENCES metric,
  PRIMARY KEY (alias, unit)
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- source：來源。一個會產生數據的物理或邏輯端點（一塊手錶、一個 HA 實體、一家醫院、一個算法）。
-- ===================================================================
CREATE TABLE source (
  -- 意圖：本地整數身份，觀測每行 1 字節
  -- 引用：無
  -- 被引用：← import.source_id [FK]；observation.source_id [FK]；correction.source_id [邏輯]；daily.source_id [邏輯]
  id          INTEGER PRIMARY KEY,
  -- 意圖：由哪段接入代碼負責（刷新、斷開、重新解碼）；與 external_id 組成全局身份
  --       'manual' | 'ocr' | 'healthkit' | 'apple_export' | 'dexcom' | 'home_assistant' | 'derived' ...
  -- 引用：無
  -- 被引用：無
  connector   TEXT    NOT NULL,
  -- 意圖：廠商側標識（設備序列號、'<HA 實例>/<entity_id>'、機構名、'<算法>@<版本>'），
  --       重連或換電腦後同一設備仍是同一來源；manual 為 ''
  -- 引用：無（指向外部系統中的對象）
  -- 被引用：無（同步時與 connector 一起把對端的 source_id 翻譯成本地 id）
  external_id TEXT    NOT NULL,
  -- 意圖：顯示名，用戶可改，不參與身份
  -- 引用：無
  -- 被引用：無
  name        TEXT    NOT NULL,
  -- 意圖：同日多來源時的選舉順序，小者勝；改了立即在 v_daily 生效，無需重算
  -- 引用：無
  -- 被引用：無（v_daily 讀取）
  priority    INTEGER NOT NULL,
  -- 意圖：各接入方式互不相同的屬性（房間、型號、算法參數、增量同步游標）。憑證不放這裡，放系統 Keychain
  -- 引用：無
  -- 被引用：無
  meta        TEXT,
  UNIQUE (connector, external_id)
) STRICT;

-- ===================================================================
-- import：導入批次。一次進入系統的數據（一個文件、一次同步、一次手動錄入、一次算法運行）。
-- 承擔溯源、按文件刪除、重新解析、OCR 待審、同步增量、擦除墓碑。
-- ===================================================================
CREATE TABLE import (
  -- 意圖：本地整數身份，兼作同步游標：同步發送 id > 對端游標的導入。
  --       review→done（OCR 確認）、→erased 時改取 max(id)+1，讓變化排到游標之後；此時無行引用它，有則外鍵拒絕
  -- 引用：無
  -- 被引用：← observation.import_id [FK]；genotype.import_id [FK]；report_text.rowid [邏輯]
  id         INTEGER PRIMARY KEY,
  -- 意圖：UUIDv7 跨設備身份，避免兩端各自建的批次撞號；按時間有序，自帶創建時間；
  --       觀測衝突時 uid 大者勝，各設備結果與到達順序無關
  -- 引用：無
  -- 被引用：← import.meta.inputs [JSON]（派生導入記錄輸入用 uid，不用會被改號的 id）
  uid        TEXT    NOT NULL UNIQUE,
  -- 意圖：交付這批數據的來源（機構、設備、導出通道）。只有全文或只有基因型的導入，靠它說明出處；斷開來源時據此找批次
  -- 引用：→ source.id [FK]
  -- 被引用：無
  source_id  INTEGER NOT NULL REFERENCES source,
  -- 意圖：'名稱@版本'，解析器修 bug 後找出需要重解析的批次：'apple-export@3' | 'ocr-ppv5@1' | 'manual' | 'eeg-alpha@2'
  -- 引用：無（指向代碼中的解析器）
  -- 被引用：無
  parser     TEXT    NOT NULL,
  -- 意圖：原始文件的 sha256，可回看報告、換參考基因組重解析、重新解碼廠商數據；無原文件（手動、HA）為 NULL。
  --       部分唯一索引保證同一文件只導入一次，否則兩個批次爭奪行歸屬，按文件刪除會刪錯
  -- 引用：→ blobs/<sha256> [文件]
  -- 被引用：無（刪除文件前與 observation.value 一起做引用檢查）
  blob       TEXT,
  -- 意圖：批次狀態。running 識別崩潰殘留；review 是 OCR 待審隊列；erased 是擦除後保留的同步墓碑
  -- 引用：無
  -- 被引用：無
  status     TEXT    NOT NULL CHECK (status IN ('running','review','done','failed','erased')),
  -- 意圖：只在批次粒度出現、因批次而異的事實（JSON）：
  --       span   {metric_id: [最早, 最晚 start_ms]}，按導入找行；與所寫的那批行同一事務更新，崩潰後也能清理
  --       candidates（OCR 待審候選）、build（基因組參考版本）、inputs（派生輸入）、拒收計數、錯誤
  -- 引用：→ metric.id（span 的鍵）[JSON]；→ import.uid（inputs）[JSON]
  -- 被引用：無
  meta       TEXT
) STRICT;
CREATE UNIQUE INDEX import_blob ON import (blob) WHERE blob IS NOT NULL;

-- ===================================================================
-- observation：觀測（核心表）。所有帶時間的數據。自然鍵 (metric_id, start_ms, source_id) 即身份，重複導入冪等。
-- 不建 import_id 索引（佔每行 18 字節，36%）。按導入找行 = 按 import.meta.span 做主鍵範圍掃描再過濾 import_id。
-- ===================================================================
CREATE TABLE observation (
  -- 意圖：測的是什麼；主鍵首位，按指標查詢是連續頁
  -- 引用：→ metric.id [FK]
  -- 被引用：← correction.metric_id [邏輯，自然鍵第 1 位]；daily.metric_id（由此聚合而來）[邏輯]
  metric_id INTEGER NOT NULL REFERENCES metric,
  -- 意圖：UTC 毫秒；整數無時區與格式歧義
  -- 引用：無
  -- 被引用：← correction.start_ms [邏輯，自然鍵第 2 位]；daily.day（與 tz_min 一起推出）[邏輯]；import.meta.span 的範圍 [JSON]
  start_ms  INTEGER NOT NULL,
  -- 意圖：主鍵第 3 位，同一時刻不同來源可並存，選舉才有可能
  -- 引用：→ source.id [FK]
  -- 被引用：← correction.source_id [邏輯，自然鍵第 3 位]；daily.source_id（由此聚合而來）[邏輯]
  source_id INTEGER NOT NULL REFERENCES source,
  -- 意圖：步數段、睡眠區間、腦電記錄的結束時刻，區間並集靠它；NULL = 瞬時點，佔 0 字節
  -- 引用：無
  -- 被引用：← daily.day（interval 按結束時刻歸日）[邏輯]
  end_ms    INTEGER,
  -- 意圖：測量當地的 UTC 偏移（分鐘），出差時也能算出「這是哪一天」；IANA 時區名用不上
  -- 引用：無
  -- 被引用：← daily.day（與 start_ms / end_ms 一起推出）[邏輯]
  tz_min    INTEGER NOT NULL,
  -- 意圖：值。動態類型：數字為整數或浮點，類別或文本為 TEXT；含義與 NULL 語義由 metric.agg 決定；
  --       刪失值（<0.5）存邊界數字，比較符在 detail
  -- 引用：→ blobs/<sha256> [文件]（僅 agg='none' 的波形塊指針）
  -- 被引用：← daily.n / sum / min / max / seconds（由此聚合而來）[邏輯]
  value     ANY CHECK (typeof(value) IN ('integer','real','text','null')),
  -- 意圖：本行由哪次導入交付，用於按文件刪除、同步增量、OCR 值回溯原圖；
  --       衝突時轉給 uid 較大（較新）的導入，所以一行屬於最近一次交付它的文件
  -- 引用：→ import.id [FK]
  -- 被引用：無
  import_id INTEGER NOT NULL REFERENCES import,
  -- 意圖：少數需要保留證據的行才填的 JSON：印刷原文、參考範圍、比較符、精度（如 'day'）、框選坐標、通道與採樣率；
  --       設備樣本為 NULL，不佔空間
  -- 引用：無
  -- 被引用：無（daily 重建時據 detail.comparator 跳過刪失值）
  detail    TEXT,
  PRIMARY KEY (metric_id, start_ms, source_id),
  CHECK (end_ms IS NULL OR end_ms >= start_ms)
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- correction：用戶更正層。用戶對外部來源數據的修改，從不改寫 observation，來源重推也覆蓋不掉。每個點只留最新一條。
-- 不加外鍵：同步時更正可能先於觀測到達；觀測被擦除後，孤立的更正無害。
-- ===================================================================
CREATE TABLE correction (
  -- 意圖：與 start_ms、source_id 一起指向被更正的觀測，用自然鍵而非行 ID，同步後依然有效
  -- 引用：→ observation.metric_id [邏輯]，即 → metric.id
  -- 被引用：無
  metric_id INTEGER NOT NULL,
  -- 意圖：同上，被更正觀測的來源
  -- 引用：→ observation.source_id [邏輯]，即 → source.id
  -- 被引用：無
  source_id INTEGER NOT NULL,
  -- 意圖：同上，被更正觀測的時刻
  -- 引用：→ observation.start_ms [邏輯]
  -- 被引用：無
  start_ms  INTEGER NOT NULL,
  -- 意圖：HLC 時間戳；兩台設備的更正合併時 at 大者勝；at 相同時比 value，大者勝（NULL 最小，所以有值的更正勝過同 at 的刪除；次序用 SQLite 的全序：NULL < 數字按數值 < 文本按 UTF-8 字節，在 SQL 裡比），與到達順序無關
  -- 引用：無
  -- 被引用：無
  at        INTEGER NOT NULL,
  -- 意圖：更正後的值；NULL = 刪除該觀測
  -- 引用：→ 取代 observation.value [邏輯]
  -- 被引用：無
  value     ANY CHECK (typeof(value) IN ('integer','real','text','null')),
  PRIMARY KEY (metric_id, source_id, start_ms)
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- genotype：基因型。按位點而非時間組織，不屬於觀測。
-- ===================================================================
CREATE TABLE genotype (
  -- 意圖：來自哪次上傳；多次上傳（不同廠商、不同版本）互不混淆，可按文件刪除；主鍵首位，按導入刪除無需索引
  -- 引用：→ import.id [FK]（參考基因組版本在 import.meta.build）
  -- 被引用：無
  import_id INTEGER NOT NULL REFERENCES import,
  -- 意圖：染色體；TEXT 因為有 'X'、'MT' 和長 contig 名；沒有 rsID 的位點靠它和 pos 定位
  -- 引用：無
  -- 被引用：無
  chrom     TEXT    NOT NULL,
  -- 意圖：位置；坐標系由所屬導入的 build 決定
  -- 引用：無（坐標系見 import.meta.build）
  -- 被引用：無
  pos       INTEGER NOT NULL,
  -- 意圖：rs 號的數字部分（省空間），支持最常用的「查 rs4680」；VCF 中沒有 ID 的位點為 NULL，建部分索引
  -- 引用：無（指向外部 dbSNP）
  -- 被引用：無
  rsid      INTEGER,
  -- 意圖：直接存等位基因字母，不依賴 REF/ALT 即可讀出：'AG' | 'TT' | '--'
  -- 引用：無
  -- 被引用：無
  genotype  TEXT    NOT NULL,
  PRIMARY KEY (import_id, chrom, pos)
) STRICT, WITHOUT ROWID;
CREATE INDEX genotype_rsid ON genotype (rsid, import_id) WHERE rsid IS NOT NULL;

-- ===================================================================
-- daily：日聚合。可隨時刪除重建的派生表，只關乎性能，不關乎正確性。每個 (指標, 本地日, 來源) 一行。
-- 不加外鍵：派生數據，重建時整體替換。
-- ===================================================================
CREATE TABLE daily (
  -- 意圖：聚合的是哪個指標
  -- 引用：→ metric.id [邏輯]（聚合自 observation.metric_id）
  -- 被引用：無
  metric_id INTEGER NOT NULL,
  -- 意圖：本地日 'YYYY-MM-DD'。instant / cumulative 按 start_ms + tz_min；interval 按結束時刻；level 按時間切分
  -- 引用：→ 由 observation.start_ms / end_ms / tz_min 推出 [邏輯]
  -- 被引用：無
  day       TEXT    NOT NULL,
  -- 意圖：每個來源各一行，選舉才能在讀取時進行（v_daily），調整優先級無需重算
  -- 引用：→ source.id [邏輯]（聚合自 observation.source_id）
  -- 被引用：無
  source_id INTEGER NOT NULL,
  -- 意圖：樣本數；求均值，判斷數據是否稀疏
  -- 引用：→ 統計自 observation 的行數 [邏輯]
  -- 被引用：無
  n         INTEGER NOT NULL,
  -- 意圖：instant / cumulative 為值之和（均值 = sum / n）；level 為「值 × 秒」的積分（均值 = sum / seconds）
  -- 引用：→ 聚合自 observation.value [邏輯]
  -- 被引用：無
  sum       REAL,
  -- 意圖：範圍圖的下界；是否有意義由 agg 決定
  -- 引用：→ 聚合自 observation.value [邏輯]
  -- 被引用：無
  min       REAL,
  -- 意圖：範圍圖的上界；是否有意義由 agg 決定
  -- 引用：→ 聚合自 observation.value [邏輯]
  -- 被引用：無
  max       REAL,
  -- 意圖：interval 為區間並集時長（睡眠時長）；level 為有讀數的時長（斷線不計）
  -- 引用：→ 由 observation.start_ms / end_ms 計算 [邏輯]
  -- 被引用：無
  seconds   INTEGER,
  PRIMARY KEY (metric_id, day, source_id)
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- report_text：報告全文（FTS5）。醫生結論、影像描述等無法結構化的敘述文字；重新 OCR 既昂貴又不確定，所以存下。
-- FTS5 不允許在列定義中寫註釋，字段說明寫在這裡：
--   rowid  意圖：= 所屬導入，一個導入最多一份全文；OCR 確認時（導入改號之後）寫入
--          引用：→ import.id [邏輯]    被引用：無
--   text   意圖：提取出的全文；trigram 分詞器讓「未見異常」這類中文子串可搜（默認 unicode61 不切中文）
--          引用：無                    被引用：無
-- ===================================================================
CREATE VIRTUAL TABLE report_text USING fts5 (text, tokenize = 'trigram');

-- 唯一讀取面：已套用更正、已排除被刪除的觀測。每個點最多一條更正，只是一個主鍵 LEFT JOIN。
-- corrected 列：1 = 值來自 correction，界面可提示「已更正」並查看原值
CREATE VIEW v_observation AS
SELECT o.metric_id, o.start_ms, o.source_id, o.end_ms, o.tz_min,
       CASE WHEN c.at IS NULL THEN o.value ELSE c.value END AS value,
       o.import_id, o.detail, (c.at IS NOT NULL) AS corrected
  FROM observation o
  LEFT JOIN correction c
         ON c.metric_id = o.metric_id AND c.source_id = o.source_id AND c.start_ms = o.start_ms
 WHERE c.at IS NULL OR c.value IS NOT NULL;

-- 每日選舉：每個 (指標, 日) 只取一個來源；優先級相同時按 source_id，結果確定。
CREATE VIEW v_daily AS
SELECT metric_id, day, source_id, n, sum, min, max, seconds
  FROM (SELECT d.*, row_number() OVER (PARTITION BY d.metric_id, d.day
                                       ORDER BY s.priority, d.source_id) AS rk
          FROM daily d JOIN source s ON s.id = d.source_id)
 WHERE rk = 1;

-- ===================================================================
-- 補丁 001（user_version 3）：AI 問診的對話記錄與模型 API key。只新增表，不改既有的表、索引、視圖。
-- 老庫由 merge.ts upgradeForMerge 的 user_version < 3 步驟建這三張表（從本文件取同一段 DDL），新庫在這裡建。
-- ===================================================================

-- chat_message：對話中的一則訊息（用戶的提問，或 agent 的一個完整回合）。寫入後只有一種修改：對報告做了決定（存或不存）後，拿掉該報告塊的結果行與原文，只留名稱、文件與項數。
-- 會話沒有自己的表：會話 = 同一 session_uid 的訊息；列表標題取第一個提問（派生，不存）。不加外鍵：同步時訊息與墓碑的到達順序不定。
-- 同步合併：按主鍵取聯集；之後刪除 chat_erased 中會話的訊息，並刪除 cites 引用了已擦除導入的回答（引用的值已由同一來源的新導入在同一指標、同一時間接管的除外；本地擦除導入時同一事務內執行同一條），再拿掉已決定報告的結果行（本地寫入訊息時同一事務內執行同一條）。
CREATE TABLE chat_message (
  -- 意圖：所屬會話的 UUIDv7（跨設備身份）；主鍵首位，一個會話的訊息是連續頁
  -- 引用：無    被引用：← chat_erased.session_uid [邏輯]
  session_uid TEXT NOT NULL,
  -- 意圖：本訊息的 UUIDv7，按時間有序、同一毫秒內單調遞增，會話內按它排序，不另存時間
  -- 引用：無    被引用：無
  uid         TEXT NOT NULL,
  -- 意圖：誰說的
  -- 引用：無    被引用：無
  role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
  -- 意圖：訊息內容，JSON 數組，沿用串流塊的詞彙（text、attachment、reasoning、tool_call、tool_result 只有狀態與行數、
  --       notice、error、usage、end、verify，以及 {type: "cites", map: {<rid>: 全局身份}}；上傳的 file、讀出的 report 與其決定
--       report_done（of = 報告所在訊息的 uid）、準備記錄的 records 與其決定 records_done）；不保存工具結果的內容
  -- 引用：→ metric.code、source (connector, external_id)、import.uid [JSON]    被引用：無
  blocks      TEXT NOT NULL,
  PRIMARY KEY (session_uid, uid)
) STRICT, WITHOUT ROWID;

-- chat_erased：被刪除會話的墓碑，永久保留，否則尚未同步的設備會把訊息送回來。同步合併：聯集。
CREATE TABLE chat_erased (
  -- 意圖：被刪除的會話
  -- 引用：→ chat_message.session_uid [邏輯]    被引用：無
  session_uid TEXT PRIMARY KEY
) STRICT, WITHOUT ROWID;

-- api_key：雲端模型的 API key，每個廠商一行，隨局域網同步到本人的其他設備；用戶下載的備份不帶本表的行。
-- 同步合併：at 大者勝；at 相同時有 key 勝過刪除，再比 key、model。
CREATE TABLE api_key (
  -- 意圖：廠商標識（如 'phala'），跨設備相同
  -- 引用：無    被引用：無
  vendor TEXT    NOT NULL PRIMARY KEY,
  -- 意圖：HLC 時間戳（nextAt 產生，與 correction.at 同一時鐘），換 key、換模型、刪除都更新它
  -- 引用：無    被引用：無（nextAt 讀取）
  at     INTEGER NOT NULL,
  -- 意圖：key 原文；NULL = 已刪除（保留這一行作墓碑）
  -- 引用：無    被引用：無
  key    TEXT,
  -- 意圖：與這個 key 一起驗證過的模型名
  -- 引用：無    被引用：無
  model  TEXT    NOT NULL
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- 補丁 002（user_version 4）：醫學資料庫的訂閱與勾選。只新增表，不改既有的表、索引、視圖。
-- 老庫由 merge.ts upgradeForMerge 的 user_version < 4 步驟建這張表（從本文件取同一段 DDL），新庫在這裡建。
-- ===================================================================

-- lib_sub：本人添加了哪些資料庫、勾選了哪些疾病。資料庫的內容在不加密的 /reference.db，可以重新下載；這裡只記選擇。
-- 隨備份與局域網同步。同步合併：at 大者勝；at 相同時未退訂勝過退訂，再比 picked。
CREATE TABLE lib_sub (
  -- 意圖：資料庫 id（如 'public.zh-hans'），跨設備相同
  -- 引用：無    被引用：無
  pack   TEXT    NOT NULL PRIMARY KEY,
  -- 意圖：HLC 時間戳（nextAt 產生，與 correction.at 同一時鐘），改勾選、退訂都更新它
  -- 引用：無    被引用：無（nextAt 讀取）
  at     INTEGER NOT NULL,
  -- 意圖：'"all"' 或疾病 id 的 JSON 數組；NULL = 已退訂（保留這一行作墓碑）
  -- 引用：無    被引用：無
  picked TEXT
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- 補丁 003（user_version 5）：通用設定與每晚睡眠。只新增表，不改既有的表、索引、視圖。
-- 老庫由 merge.ts upgradeForMerge 的 user_version < 5 步驟建這兩張表（從本文件取同一段 DDL）並重算 sleep_night，新庫在這裡建。
-- ===================================================================

-- setting：跨設備同步的使用者設定，一個鍵一行（鍵在 setting.ts 登記；不認識的鍵照存、照轉發）。
-- 隨備份與局域網同步。同步合併：at 大者勝；at 相同時有值勝過 NULL，再比值。
CREATE TABLE setting (
  -- 意圖：設定鍵（如 'sleep.source'），跨設備相同
  -- 引用：無    被引用：無
  key   TEXT    NOT NULL PRIMARY KEY,
  -- 意圖：HLC 時間戳（nextAt 產生，與 correction.at 同一時鐘），每次修改都更新它
  -- 引用：無    被引用：無（nextAt 讀取）
  at    INTEGER NOT NULL,
  -- 意圖：設定值；NULL = 恢復默認（保留這一行作墓碑）
  -- 引用：sleep.source 為 JSON ["connector","external_id"] → source (connector, external_id) [JSON]    被引用：無
  value ANY CHECK (typeof(value) IN ('integer','real','text','null'))
) STRICT, WITHOUT ROWID;

-- sleep_night：每個來源每晚一行的睡眠彙總，由 observation 派生（同 daily，不同步、不備份），選用哪個來源在讀取時決定。
-- version 與程序的計算版本不同時整表重算。
CREATE TABLE sleep_night (
  -- 意圖：本地日 'YYYY-MM-DD'，按主睡眠的結束時刻
  -- 引用：→ 由 observation.end_ms / tz_min 推出 [邏輯]    被引用：無
  day        TEXT    NOT NULL,
  -- 意圖：哪個來源的這一晚
  -- 引用：→ source.id [邏輯]    被引用：無
  source_id  INTEGER NOT NULL,
  -- 意圖：staged = 有分期片段；total = 只有廠商總睡眠；bed = 只有在床時段
  -- 引用：無    被引用：無
  kind       TEXT    NOT NULL CHECK (kind IN ('staged','total','bed')),
  -- 意圖：主睡眠開始、結束（毫秒）
  -- 引用：→ 由 observation.start_ms / end_ms 推出 [邏輯]    被引用：無
  start_ms   INTEGER NOT NULL,
  end_ms     INTEGER NOT NULL,
  -- 意圖：主睡眠結束時的時區偏移（分鐘）
  -- 引用：→ observation.tz_min [邏輯]    被引用：無
  tz_min     INTEGER NOT NULL,
  -- 意圖：睡著的時長（毫秒）；NULL = 來源沒有給出
  -- 引用：→ 由 observation 計算 [邏輯]    被引用：無
  asleep_ms  INTEGER,
  -- 意圖：在床時長（毫秒）
  -- 引用：→ 由 observation 計算 [邏輯]    被引用：無
  bed_ms     INTEGER NOT NULL,
  -- 意圖：同一天其他睡眠（小睡）的總時長（毫秒）
  -- 引用：→ 由 observation 計算 [邏輯]    被引用：無
  nap_ms     INTEGER NOT NULL,
  -- 意圖：小睡時段，JSON [[start, end, tz], …]；NULL = 沒有
  -- 引用：無    被引用：無
  naps       TEXT,
  -- 意圖：分期時長，JSON {core, deep, rem, unspecified, awake}（毫秒）；NULL = 沒有分期
  -- 引用：無    被引用：無
  stages     TEXT,
  -- 意圖：睡眠效率（%），來源給出或由睡著 / 在床算出；NULL = 無法得出
  -- 引用：→ observation 'x:sleep_efficiency' [邏輯]    被引用：無
  efficiency REAL,
  -- 意圖：算出這一行的程序版本
  -- 引用：無    被引用：無
  version    INTEGER NOT NULL,
  PRIMARY KEY (day, source_id)
) STRICT, WITHOUT ROWID;

-- ===================================================================
-- 補丁 005（user_version 7）：餐食。只新增表，不改既有的表、索引、視圖。user_version 6 不使用。
-- 老庫由 merge.ts upgradeForMerge 的 user_version < 7 步驟建這三張表（從本文件取同一段 DDL），新庫在這裡建。
-- 不放 observation 的原因：一餐的身份是來源的訂單號而不是時間，付款時間、菜品、份數都可能事後更改或整單作廢。
-- 沒有餐食時，備份與同步包不帶這三張表，舊版程序因此仍可讀取。
-- ===================================================================

-- meal：來源的一張訂單或一次用餐記錄，一單一行，保存來源的最新內容。
-- 同步合併：revision 大者勝；相同時作廢勝過有效，再比 import.uid，再比全部內容。勝者連同菜品與營養整餐替換。
CREATE TABLE meal (
  -- 意圖：本地主鍵，讓菜品與營養的行不必重複訂單號
  -- 引用：無    被引用：← meal_item.meal_id
  id          INTEGER PRIMARY KEY,
  -- 意圖：哪個來源、哪個會員帳號的記錄；同一人的兩個會員帳號是兩個來源
  -- 引用：→ source.id    被引用：無
  source_id   INTEGER NOT NULL REFERENCES source,
  -- 意圖：來源的訂單 id，與 source_id 一起是跨設備身份；更新、作廢、「這一餐不算」都按它找
  -- 引用：無    被引用：← setting 'meal.out.<sha256>' [邏輯]
  external_id TEXT    NOT NULL CHECK (external_id <> ''),
  -- 意圖：來源給的訂單修訂號，每次更改遞增；使晚到的舊內容不能蓋掉新內容或讓作廢的餐復活
  -- 引用：無    被引用：無
  revision    INTEGER NOT NULL CHECK (revision >= 0),
  -- 意圖：1 = 已作廢或全退；保留這一行作墓碑，否則恢復舊備份時會回來
  -- 引用：無    被引用：無
  voided      INTEGER NOT NULL CHECK (voided IN (0, 1)),
  -- 意圖：用餐時間（食堂為付款時間），UTC 毫秒
  -- 引用：無    被引用：無
  start_ms    INTEGER NOT NULL CHECK (start_ms >= 0),
  -- 意圖：當地時區偏移（分鐘），換算當地幾點用餐
  -- 引用：無    被引用：無
  tz_min      INTEGER NOT NULL CHECK (tz_min BETWEEN -840 AND 840),
  -- 意圖：來源認定的用餐日；隔日付款或跨午夜時與 start_ms 的日期不同，不可由它推出
  -- 引用：無    被引用：無
  day         TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  -- 意圖：餐次；同一天同一餐次的幾張單合成一餐顯示；NULL = 來源沒有給出或不認識
  -- 引用：無    被引用：無
  period      TEXT    CHECK (period IN ('breakfast','lunch','dinner','snack')),
  -- 意圖：這份內容來自哪次導入；擦除、同步、合併次序都依據它
  -- 引用：→ import.id    被引用：無
  import_id   INTEGER NOT NULL REFERENCES import,
  -- 意圖：只供顯示的來源資料（如小票單號），JSON 物件；要篩選或計算的內容不得放這裡
  -- 引用：無    被引用：無
  detail      TEXT    CHECK (detail IS NULL OR (json_valid(detail) AND json_type(detail) = 'object')),
  UNIQUE (source_id, external_id)
) STRICT;

-- meal_item：一餐中的一道菜。隨所屬的餐整體替換，不單獨合併。
CREATE TABLE meal_item (
  -- 意圖：屬於哪一餐
  -- 引用：→ meal.id    被引用：← meal_nutrient.meal_id
  meal_id  INTEGER NOT NULL REFERENCES meal,
  -- 意圖：在這一餐中的次序，從 0 起；同一道菜可以出現兩行
  -- 引用：無    被引用：← meal_nutrient.line
  line     INTEGER NOT NULL CHECK (line >= 0),
  -- 意圖：來源的菜品代碼，改名後仍是同一道菜，用於統計點過幾次；NULL = 來源沒有代碼
  -- 引用：無    被引用：無
  dish     TEXT,
  -- 意圖：點餐當時的菜名（英文）
  -- 引用：無    被引用：無
  name     TEXT    NOT NULL CHECK (name <> ''),
  -- 意圖：實得份數，已減去退回的；營養值 × 份數 = 這道菜的量
  -- 引用：無    被引用：無
  portions REAL    NOT NULL CHECK (portions > 0 AND portions < 1e6),
  -- 意圖：只供顯示的來源資料（其他語言的菜名、每份份量文字、過敏原原文），JSON 物件；要篩選或計算的內容不得放這裡
  -- 引用：無    被引用：無
  detail   TEXT    CHECK (detail IS NULL OR (json_valid(detail) AND json_type(detail) = 'object')),
  PRIMARY KEY (meal_id, line)
) STRICT, WITHOUT ROWID;

-- meal_nutrient：一道菜一份含多少某種營養。沒有行 = 未知，0 = 確實為零。
CREATE TABLE meal_nutrient (
  -- 意圖：哪一餐、哪道菜
  -- 引用：→ meal_item (meal_id, line)    被引用：無
  meal_id   INTEGER NOT NULL,
  line      INTEGER NOT NULL,
  -- 意圖：哪種營養；代碼為 FAO/INFOODS 標籤（'infoods:…'），單位由 metric.unit 決定；其他代碼由程序拒收
  -- 引用：→ metric.id    被引用：無
  metric_id INTEGER NOT NULL REFERENCES metric,
  -- 意圖：每份的含量
  -- 引用：無    被引用：無
  amount    REAL    NOT NULL CHECK (amount >= 0 AND amount < 1e9),
  PRIMARY KEY (meal_id, line, metric_id),
  FOREIGN KEY (meal_id, line) REFERENCES meal_item
) STRICT, WITHOUT ROWID;
