import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { messageMatch, messageTerms, splitCjk } from "../src/index.ts";

/** The rows of `texts` that `query` finds in an FTS5 index over split text. */
function found(texts: readonly string[], query: string): string[] {
	const db = new DatabaseSync(":memory:");
	try {
		db.exec("CREATE VIRTUAL TABLE messages USING fts5(text)");
		const insert = db.prepare("INSERT INTO messages(rowid, text) VALUES (?, ?)");
		texts.forEach((text, index) => void insert.run(index + 1, splitCjk(text)));
		const match = messageMatch(query);
		if (match === undefined) return [];
		const rows = db.prepare("SELECT rowid AS id FROM messages WHERE messages MATCH ? ORDER BY rowid").all(match) as { id: number }[];
		return rows.map((row) => texts[row.id - 1] ?? "");
	} finally {
		db.close();
	}
}

describe("search terms over text without spaces", () => {
	it("finds a word inside a run of Chinese, Japanese or Korean", () => {
		expect(found(["明天下午的压缩测试", "Tomorrow at noon"], "压缩")).toEqual(["明天下午的压缩测试"]);
		expect(found(["東京タワーの写真"], "タワー")).toEqual(["東京タワーの写真"]);
		expect(found(["서울에서만나요"], "만나")).toEqual(["서울에서만나요"]);
	});

	it("does not join words across punctuation", () => {
		expect(found(["先解压，缩小图片"], "压缩")).toEqual([]);
	});

	it("needs every term, in any order, and keeps Latin words whole", () => {
		const texts = ["用 SQLite 保存会议纪要", "会议改期", "SQLite tips"];
		expect(found(texts, "会议 SQLite")).toEqual(["用 SQLite 保存会议纪要"]);
		expect(found(["a planet"], "plan")).toEqual([]);
	});

	it("takes quotes and FTS5 operators as text", () => {
		expect(found(['say "hello" now'], '"hello"')).toEqual(['say "hello" now']);
		expect(() => found(["x"], 'NEAR( OR * "')).not.toThrow();
		expect(messageTerms(" a\0b  c ")).toEqual(["a", "b", "c"]);
		expect(messageMatch("  ")).toBeUndefined();
	});
});
