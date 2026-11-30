import assert from "node:assert/strict";
import { test } from "node:test";
import { type Rec, describe, describeDiff, diff, diffBounds, snapshot } from "../shared/board.ts";
import { MENTION, handoverText } from "../shared/handover.ts";

const rt = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const note = (id: string, text: string, x = 0, y = 0, extra: Partial<Rec> = {}): Rec => ({
	id: `shape:${id}`,
	typeName: "shape",
	type: "note",
	x,
	y,
	parentId: "page:page",
	props: { richText: rt(text), color: "yellow" },
	...extra,
});
const page: Rec = { id: "page:page", typeName: "page", name: "Page 1" };

test("describe marks user shapes and nests frames", () => {
	const frame: Rec = { id: "shape:ideas", typeName: "shape", type: "frame", x: 0, y: 0, parentId: "page:page", props: { name: "Ideas", w: 400, h: 300 }, meta: { agent: true } };
	const text = describe({ records: [page, frame, note("a", "cheaper shipping", 40, 40, { parentId: "shape:ideas" }), note("b", "loyalty", 500, 0)], selected: ["shape:b"] });
	assert.match(text, /^board: 1 frame, 2 notes · 2 by the user/);
	assert.match(text, /user's selection: b/);
	assert.match(text, /frame ideas "Ideas" @0,0 400×300\n {2}note a \(user\) "cheaper shipping" @40,40/);
});

test("diff finds added, changed, moved and removed shapes", () => {
	const before = snapshot([page, note("a", "one"), note("b", "two", 100, 0), note("c", "three", 200, 0)]);
	const after = snapshot([page, note("a", "one!"), note("b", "two", 400, 0), note("d", "four", 0, 300)]);
	const d = diff(before, after);
	assert.deepEqual(d.added.map((e) => e.id), ["d"]);
	assert.deepEqual(d.changed.map((c) => c.after.id), ["a"]);
	assert.deepEqual(d.moved.map((m) => m.after.id), ["b"]);
	assert.deepEqual(d.removed.map((e) => e.id), ["c"]);
	const text = describeDiff(d);
	assert.match(text, /text "one" → "one!"/);
	assert.match(text, /@100,0 → @400,0/);
	assert.deepEqual(diffBounds(d), { x: 0, y: 0, w: 600, h: 500 });
});

test("small nudges don't count as moves", () => {
	const d = diff(snapshot([note("a", "x")]), snapshot([note("a", "x", 10, 5)]));
	assert.equal(describeDiff(d), "no changes since you last looked");
});

test("handover text for done, ask and mention", () => {
	const d = diff(snapshot([]), snapshot([note("a", "idea")]));
	const done = handoverText({ kind: "done", text: "grouped by theme", diff: d, hasImage: true, file: "whiteboard.tldr" });
	assert.match(done, /^\[whiteboard \(whiteboard.tldr\)\] I'm done/);
	assert.match(done, /grouped by theme/);
	assert.match(done, /added:\n {2}note a \(user\) "idea"/);
	assert.match(done, /picture of the area I changed/);
	const empty = diff(snapshot([]), snapshot([]));
	const ask = handoverText({ kind: "ask", text: "which is riskiest?", selection: [...snapshot([note("a", "idea")]).values()], diff: empty, hasImage: false });
	assert.doesNotMatch(ask, /Changes since/);
	assert.match(ask, /About my selection:\n {2}note a/);
	assert.equal("@pi: expand this".replace(MENTION, ""), "expand this");
	assert.ok(!MENTION.test("@pilot"));
});
