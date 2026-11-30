// The whiteboard page: a tldraw editor wired to the pi extension. Commands arrive over SSE; the board
// autosaves; the dock, keyboard shortcuts and @pi notes hand the board back to pi.
import { createRoot } from "react-dom/client";
import { Box, type Editor, type TLShapeId, Tldraw, createShapeId, loadSnapshot, serializeTldrawJson } from "tldraw";
import "tldraw/tldraw.css";
import "./style.css";
import { plainText } from "../shared/board.ts";
import { MENTION } from "../shared/handover.ts";
import type { LookRequest, LookResult, Op } from "../shared/ops.ts";
import { applyOps } from "./apply.ts";
import { Dock } from "./dock.tsx";
import { addReply, getState, setState, toast } from "./state.ts";

const token = new URLSearchParams(location.search).get("t") ?? "";
const clientId = Math.random().toString(36).slice(2);
const api = (path: string) => `${path}${path.includes("?") ? "&" : "?"}t=${encodeURIComponent(token)}`;
const PADDING = 32;
const HANDOVER_IMAGE = 1400;
const HIGHLIGHT_MS = 2500;

let editor: Editor | undefined;
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> = Promise.resolve();
/** Shapes the user created or changed since the last handover: the area a "Done" picture shows. */
const userTouched = new Set<TLShapeId>();
let highlightTimer: ReturnType<typeof setTimeout> | undefined;

// ---------- saving ----------
async function save() {
	if (!editor || !loaded || getState().connection === "superseded") return;
	const res = await fetch(api("/save"), { method: "POST", headers: { "content-type": "application/json" }, body: await serializeTldrawJson(editor) });
	if (!res.ok) setState({ error: `Couldn't save: ${await res.text()}` });
}

function scheduleSave(ms = 400) {
	clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		saving = saving.then(save).catch((e) => setState({ error: `Couldn't save: ${e}` }));
	}, ms);
}

async function flush() {
	clearTimeout(saveTimer);
	saving = saving.then(save);
	await saving;
}

// ---------- pictures ----------
async function blobToBase64(blob: Blob): Promise<string> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(bin);
}

const sid = (id: string) => (id.startsWith("shape:") ? (id as TLShapeId) : createShapeId(id));

/** Render shapes or a region with tldraw's own export, scaled so the longest side fits maxSize. */
async function look(ed: Editor, req: LookRequest): Promise<LookResult> {
	const onPage = [...ed.getCurrentPageShapeIds()];
	let region: Box | undefined;
	let ids: TLShapeId[];
	if (req.viewport) region = ed.getViewportPageBounds();
	else if (req.region) region = new Box(req.region.x, req.region.y, req.region.w, req.region.h);
	if (region) ids = onPage.filter((id) => ed.getShapePageBounds(id)?.collides(region!));
	else if (req.ids?.length) {
		ids = req.ids.map(sid);
		const missing = ids.filter((id) => !ed.getShape(id));
		if (missing.length) throw new Error(`not on the board: ${missing.map((id) => id.slice(6)).join(", ")}`);
	} else ids = onPage;
	if (!ids.length) throw new Error(region ? "nothing on the board in that area" : "the board is empty");
	const bounds = region ?? ed.getShapesPageBounds(ids);
	if (!bounds) throw new Error("couldn't measure those shapes");
	const scale = Math.min(2, req.maxSize / (Math.max(bounds.w, bounds.h) + PADDING * 2));
	const { blob, width, height } = await ed.toImage(ids, {
		format: "png",
		scale,
		pixelRatio: 1,
		background: true,
		padding: region ? 0 : PADDING,
		...(region ? { bounds: region } : {}),
	});
	return { data: await blobToBase64(blob), width, height, bounds: { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }, shapes: ids.length };
}

function boardView(ed: Editor) {
	const v = ed.getViewportPageBounds();
	return {
		records: ed.store.allRecords().filter((r) => r.typeName === "shape" || r.typeName === "binding" || r.typeName === "page"),
		selected: ed.getSelectedShapeIds(),
		currentPageId: ed.getCurrentPageId(),
		viewport: { x: v.x, y: v.y, w: v.w, h: v.h },
	};
}

// ---------- handovers ----------
type Kind = "done" | "ask" | "mention";

/** The picture for a handover: what you changed (Done), your selection (Ask), the note's surroundings (@pi). */
async function handoverImage(ed: Editor, kind: Kind, noteId?: TLShapeId) {
	if (!getState().picture) return undefined;
	let req: LookRequest = { viewport: true, maxSize: HANDOVER_IMAGE };
	const sel = ed.getSelectedShapeIds();
	if (kind === "mention" && noteId) {
		const b = ed.getShapePageBounds(noteId);
		if (b) req = { region: { x: b.x - 400, y: b.y - 300, w: b.w + 800, h: b.h + 600 }, maxSize: HANDOVER_IMAGE };
	} else if (kind === "ask" && sel.length) req = { ids: sel, maxSize: HANDOVER_IMAGE };
	else if (kind === "done") {
		const changed = [...userTouched].filter((id) => ed.getShape(id));
		const b = changed.length ? ed.getShapesPageBounds(changed) : undefined;
		if (b) req = { region: { x: b.x - 200, y: b.y - 200, w: b.w + 400, h: b.h + 400 }, maxSize: HANDOVER_IMAGE };
	}
	try {
		const shot = await look(ed, req);
		return { data: shot.data, mimeType: "image/png" };
	} catch {
		return undefined; // empty board or area: hand over without a picture
	}
}

async function handover(kind: Kind, text?: string, noteId?: TLShapeId) {
	const ed = editor;
	if (!ed || getState().connection !== "live") return;
	await flush();
	const image = await handoverImage(ed, kind, noteId);
	const res = await fetch(api("/signal"), {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ kind, text, noteId: noteId?.slice(6), view: boardView(ed), image }),
	});
	if (!res.ok) {
		setState({ error: `Couldn't reach pi: ${await res.text()}` });
		return;
	}
	userTouched.clear();
	toast(kind === "done" ? "Handed the board to pi" : kind === "ask" ? "Asked pi" : "Sent the note to pi");
}

// @pi notes: when you finish editing a shape whose text starts with "@pi", send it (once per text).
function watchMentions(ed: Editor) {
	let editing: TLShapeId | null = null;
	ed.store.listen(
		() => {
			const now = ed.getEditingShapeId();
			if (editing && now !== editing) {
				const shape = ed.getShape(editing);
				const text = plainText((shape?.props as { richText?: unknown } | undefined)?.richText);
				if (shape && MENTION.test(text) && shape.meta?.piAsked !== text) {
					ed.updateShape({ id: shape.id, type: shape.type, meta: { ...shape.meta, piAsked: text } });
					void handover("mention", text.replace(MENTION, ""), shape.id);
				}
			}
			editing = now;
		},
		{ scope: "session" },
	);
}

// ---------- commands from pi ----------
async function handle(ed: Editor, type: string, payload: { ops?: Op[]; say?: string } & LookRequest) {
	switch (type) {
		case "ops": {
			const wasEmpty = ed.getCurrentPageShapeIds().size === 0;
			const result = applyOps(ed, payload.ops ?? []);
			if (wasEmpty) ed.zoomToFit({ animation: { duration: 300 } });
			highlight(ed, result.touched.map(sid));
			if (payload.say) addReply(payload.say);
			await flush();
			return result;
		}
		case "records":
			return boardView(ed);
		case "look":
			return look(ed, payload);
		default:
			throw new Error(`unknown command ${type}`);
	}
}

/** Outline what pi just touched for a moment; bring it into view if none of it is visible. */
function highlight(ed: Editor, ids: TLShapeId[]) {
	const live = ids.filter((id) => ed.getShape(id));
	if (!live.length) return;
	ed.setHintingShapes(live);
	clearTimeout(highlightTimer);
	highlightTimer = setTimeout(() => ed.setHintingShapes([]), HIGHLIGHT_MS);
	const b = ed.getShapesPageBounds(live);
	if (b && !ed.getViewportPageBounds().collides(b)) ed.zoomToBounds(b, { inset: 120, animation: { duration: 300 } });
}

function connect(ed: Editor) {
	const es = new EventSource(api(`/events?client=${clientId}`));
	es.addEventListener("cmd", async (e) => {
		const { id, type, payload } = JSON.parse((e as MessageEvent).data);
		let body: unknown;
		try {
			body = { id, ok: true, value: await handle(ed, type, payload) };
		} catch (err) {
			body = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
		}
		await fetch(api("/result"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	});
	es.addEventListener("status", (e) => {
		const s = JSON.parse((e as MessageEvent).data);
		setState({ busy: !!s.busy, queued: !!s.queued });
	});
	es.addEventListener("reply", (e) => addReply(JSON.parse((e as MessageEvent).data).text));
	es.addEventListener("reload", () => location.reload());
	es.addEventListener("superseded", () => {
		es.close();
		setState({ connection: "superseded", error: "This board is open in another tab; this one no longer saves. Reload to take over." });
	});
	es.onerror = () => {
		if (getState().connection !== "superseded") setState({ connection: "lost" });
	};
	es.onopen = () => setState({ connection: "live", error: "" });
}

function shortcuts() {
	window.addEventListener(
		"keydown",
		(e) => {
			if (!(e.metaKey || e.ctrlKey)) return;
			if (e.key === "Enter") {
				e.preventDefault();
				e.stopPropagation();
				void handover("done");
			} else if (e.key.toLowerCase() === "j") {
				e.preventDefault();
				e.stopPropagation();
				setState({ asking: !getState().asking });
			}
		},
		{ capture: true },
	);
}

async function mount(ed: Editor) {
	editor = ed;
	// SAFETY: a debugging handle on window; nothing in the page reads it.
	(window as unknown as { editor: Editor }).editor = ed;
	const res = await fetch(api("/doc"));
	if (!res.ok) {
		setState({ error: `Couldn't load the board: ${await res.text()}` });
		return;
	}
	const { file, json } = await res.json();
	const name = String(file).split("/").pop() ?? "whiteboard";
	document.title = `${name} · pi whiteboard`;
	setState({ file });
	if (json) {
		const doc = JSON.parse(json);
		loadSnapshot(ed.store, { document: { schema: doc.schema, store: Object.fromEntries(doc.records.map((r: { id: string }) => [r.id, r])) } } as never);
		ed.zoomToFit();
	}
	loaded = true;
	ed.store.listen(() => scheduleSave(), { scope: "document" });
	ed.store.listen(
		(entry) => {
			for (const r of [...Object.values(entry.changes.added), ...Object.values(entry.changes.updated).map(([, to]) => to)])
				if (r.typeName === "shape") userTouched.add(r.id as TLShapeId);
		},
		{ scope: "document", source: "user" },
	);
	watchMentions(ed);
	connect(ed);
}

shortcuts();
createRoot(document.getElementById("root")!).render(
	<div style={{ position: "fixed", inset: 0 }}>
		<Tldraw onMount={(ed) => void mount(ed)} />
		<Dock actions={{ done: () => void handover("done"), ask: (q) => void handover("ask", q) }} />
	</div>,
);
