// End to end: the extension (with a stand-in pi) opens the board in a real headless Chrome; pi's tools edit
// and read it; the "user" edits through the page and hands the board over with the real Done button and an
// @pi note. Skips without Chrome or a build. Run: npm run build && npm test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import extension from "../extension/index.ts";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function skipReason(): string | false {
	if (!existsSync(CHROME)) return "Chrome not found (set CHROME)";
	if (!existsSync(join(root, "web/dist/app.js"))) return "run npm run build first";
	return false;
}
const skip = skipReason();

type Content = string | { type: string; text?: string; data?: string }[];
interface ToolResult {
	content: { type: string; text?: string; data?: string }[];
	details: Record<string, unknown>;
}
interface Tool {
	execute: (id: string, params: unknown) => Promise<ToolResult>;
}

let dir: string;
const tools = new Map<string, Tool>();
const handlers = new Map<string, ((e: unknown, ctx: unknown) => unknown)[]>();
const sent: Content[] = [];
let page: { eval: <T>(expr: string) => Promise<T>; close: () => void } | undefined;

const fakePi = {
	registerTool: (t: Tool & { name: string }) => tools.set(t.name, t),
	registerCommand: () => {},
	on: (name: string, h: (e: unknown, ctx: unknown) => unknown) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
	sendUserMessage: (c: Content) => sent.push(c),
};
const fire = async (name: string, e: unknown = {}) => {
	for (const h of handlers.get(name) ?? []) await h(e, { cwd: dir });
};
const call = (name: string, params: unknown = {}) => tools.get(name)!.execute("t", params);
const text = (r: ToolResult) => r.content.find((c) => c.type === "text")?.text ?? "";
const sentText = (c: Content) => (typeof c === "string" ? c : c.find((x) => x.type === "text")?.text ?? "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(fn: () => T | Promise<T>, what: string, ms = 8000): Promise<NonNullable<T>> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const v = await fn();
		if (v) return v as NonNullable<T>;
		await sleep(100);
	}
	throw new Error(`timed out waiting for ${what}`);
}

/** Attach to the page over the DevTools protocol, to act as the user. */
async function attach(): Promise<NonNullable<typeof page>> {
	const portFile = join(dir, "chrome", "DevToolsActivePort");
	const port = (await until(() => existsSync(portFile) && readFileSync(portFile, "utf8").split("\n")[0], "Chrome's debug port")) as string;
	const targets = await until(async () => {
		const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
		return list.find((t) => t.type === "page" && t.url.includes("127.0.0.1"));
	}, "the board page");
	const ws = new WebSocket(targets.webSocketDebuggerUrl);
	await new Promise((r) => ws.addEventListener("open", r, { once: true }));
	let next = 1;
	const waiting = new Map<number, (v: { result?: { result?: { value?: unknown } }; error?: unknown }) => void>();
	ws.addEventListener("message", (m) => {
		const msg = JSON.parse(String(m.data));
		waiting.get(msg.id)?.(msg);
	});
	return {
		eval: async <T,>(expression: string) => {
			const id = next++;
			const res = await new Promise<{ result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }>((r) => {
				waiting.set(id, r as never);
				ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
			});
			if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails));
			return res.result?.result?.value as T;
		},
		close: () => ws.close(),
	};
}

before(async () => {
	if (skip) return;
	dir = mkdtempSync(join(tmpdir(), "pi-whiteboard-"));
	const wrapper = join(dir, "chrome.sh");
	writeFileSync(
		wrapper,
		`#!/bin/sh\nexec "${CHROME}" --headless=new --disable-gpu --no-first-run --no-default-browser-check --remote-debugging-port=0 --user-data-dir="${join(dir, "chrome")}" --window-size=1400,900 "$1" >/dev/null 2>&1 &\n`,
	);
	chmodSync(wrapper, 0o755);
	process.env.PI_WHITEBOARD_BROWSER = wrapper;
	extension(fakePi as never);
	await fire("session_start");
});

after(async () => {
	page?.close();
	await fire("session_shutdown");
	if (dir) {
		try {
			execFileSync("pkill", ["-f", join(dir, "chrome")]);
		} catch {
			// pkill exits 1 when Chrome has already gone: nothing to clean up.
		}
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
});

test("pi opens, edits, reads and looks at the board", { skip }, async () => {
	const opened = await call("whiteboard_open", { file: "ideas.tldr" });
	assert.match(text(opened), /Opened ideas\.tldr/);
	assert.match(text(opened), /board ideas\.tldr: empty/);
	page = await attach();
	await until(() => page!.eval<boolean>("!!window.editor"), "the editor");

	const edited = await call("whiteboard_edit", {
		say: "Seeded a few ideas",
		ops: [
			{ op: "note", id: "n1", text: "free shipping" },
			{ op: "note", id: "n2", text: "loyalty points" },
			{ op: "note", id: "n3", text: "faster checkout" },
			{ op: "note", id: "n4", text: "one-click reorder" },
			{ op: "box", id: "goal", label: "Grow repeat purchases", color: "violet" },
			{ op: "connect", from: "n2", to: "goal", label: "drives" },
			{ op: "connect", from: "nope", to: "goal" },
			{ op: "cluster", groups: [{ label: "Incentives", ids: ["n1", "n2"] }, { label: "Convenience", ids: ["n3", "n4"] }] },
		],
	});
	const out = text(edited);
	assert.match(out, /clustered 4 shapes into 2 groups: Incentives, Convenience \(frame ids: theme-incentives "Incentives", theme-convenience "Convenience"\)/);
	assert.match(out, /connect nope->goal: from "nope" isn't on the board/);
	assert.match(out, /frame theme-incentives "Incentives"[^\n]*\n {2}note n1 "free shipping"/);
	assert.match(out, /arrow n2->goal n2 → goal "drives"/);
	assert.deepEqual((edited.details.touched as string[]).sort().slice(0, 2), ["goal", "n1"]);
	await until(() => page!.eval<boolean>(`[...document.querySelectorAll('.pw-reply')].some(e => e.textContent.includes('Seeded a few ideas'))`), "the say message on the board");

	const saved = await until(() => existsSync(join(dir, "ideas.tldr")) && JSON.parse(readFileSync(join(dir, "ideas.tldr"), "utf8")), "the autosave");
	assert.ok(saved.records.some((r: { id: string }) => r.id === "shape:goal"));

	const read = text(await call("whiteboard_read"));
	assert.match(read, /since you last looked: no changes/);
	assert.match(read, /user's view: @/);

	const look = await call("whiteboard_look", { ids: ["goal"] });
	assert.ok(look.content.some((c) => c.type === "image" && (c.data?.length ?? 0) > 1000));
});

test("Done hands over the user's changes with a picture", { skip }, async () => {
	await page!.eval(`(() => {
		const e = window.editor;
		e.createShape({ id: 'shape:mine', type: 'note', x: 900, y: 600, props: { richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'subscription box?' }] }] } } });
		e.updateShape({ id: 'shape:n3', type: 'note', props: { richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'guest checkout' }] }] } } });
		e.select('shape:mine');
	})()`);
	await sleep(600);
	sent.length = 0;
	await page!.eval(`document.querySelector('.pw-btn.primary').click()`);
	const msg = await until(() => sent[0], "the handover message");
	assert.ok(Array.isArray(msg) && msg.some((c) => c.type === "image"), "Done attaches a picture");
	const t = sentText(msg);
	assert.match(t, /^\[whiteboard \(ideas\.tldr\)\] I'm done, take a look/);
	assert.match(t, /added:\n {2}note mine \(user\) "subscription box\?"/);
	assert.match(t, /changed:\n {2}note n3 "guest checkout"[^\n]*\[text "faster checkout" → "guest checkout"\]/);
	assert.match(t, /My selection:\n {2}note mine \(user\)/);

	// pi works and replies: the board shows the status and the reply.
	await fire("agent_start");
	await until(() => page!.eval<boolean>(`document.querySelector('.pw-status').textContent.includes('working')`), "the working status");
	await fire("agent_end", { messages: [{ role: "assistant", content: [{ type: "text", text: "Nice: a subscription box fits Convenience." }] }] });
	await fire("agent_settled");
	await until(() => page!.eval<boolean>(`[...document.querySelectorAll('.pw-reply')].some(e => e.textContent.includes('subscription box fits'))`), "the reply on the board");
	await until(() => page!.eval<boolean>(`document.querySelector('.pw-status').textContent.includes('ready')`), "the ready status");
});

test("an @pi note is sent when the user finishes typing it, once", { skip }, async () => {
	sent.length = 0;
	await page!.eval(`(() => {
		const e = window.editor;
		e.createShape({ id: 'shape:ask1', type: 'note', x: 900, y: 900, props: { richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '@pi what are we missing?' }] }] } } });
		e.setEditingShape('shape:ask1');
	})()`);
	await sleep(100);
	await page!.eval(`window.editor.setEditingShape(null)`);
	const msg = await until(() => sent[0], "the @pi message");
	assert.match(sentText(msg), /@pi note ask1: "what are we missing\?"/);
	// Editing it again without changing the text doesn't resend.
	await page!.eval(`window.editor.setEditingShape('shape:ask1')`);
	await sleep(100);
	await page!.eval(`window.editor.setEditingShape(null)`);
	await sleep(800);
	assert.equal(sent.length, 1);

	// pi replies next to the note.
	const res = await call("whiteboard_edit", { ops: [{ op: "note", id: "ask1-reply", text: "pricing tiers", color: "light-violet" }, { op: "connect", from: "ask1", to: "ask1-reply" }] });
	const pos = await page!.eval<{ note: number[]; reply: number[] }>(`(() => {
		const b = (id) => { const x = window.editor.getShapePageBounds(id); return [x.minX, x.maxX, x.minY]; };
		return { note: b('shape:ask1'), reply: b('shape:ask1-reply') };
	})()`);
	assert.ok(pos.reply[0] > pos.note[1], `reply sits to the right of the note: ${JSON.stringify(pos)}`);
	assert.ok(Math.abs(pos.reply[2] - pos.note[2]) < 1, "and level with it");
	assert.match(text(res), /created note ask1-reply/);
});
