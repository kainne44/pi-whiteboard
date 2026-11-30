// Turns tldraw records into what the model reads: a compact outline of the board, and a diff between two
// moments ("what changed since pi last looked"). Pure: works on records from the tab or from a .tldr file.

/** The record props this module reads; tldraw records carry more. */
export interface RecProps {
	geo?: string;
	color?: string;
	fill?: string;
	dash?: string;
	name?: string;
	text?: string;
	richText?: unknown;
	w?: number;
	h?: number;
	growY?: number;
	terminal?: string;
	start?: { x: number; y: number };
	end?: { x: number; y: number };
	[key: string]: unknown;
}

export interface Rec {
	id: string;
	typeName: string;
	type?: string;
	x?: number;
	y?: number;
	parentId?: string;
	index?: string;
	name?: string;
	fromId?: string;
	toId?: string;
	props?: RecProps;
	meta?: { agent?: boolean; [key: string]: unknown };
}

export interface BoardView {
	records: Rec[];
	selected?: string[];
	currentPageId?: string;
	/** What the user is looking at, in page coordinates. */
	viewport?: { x: number; y: number; w: number; h: number };
}

/** One shape, flattened to the facts the model cares about. */
export interface Entry {
	id: string;
	kind: string;
	byUser: boolean;
	text: string;
	parent: string;
	x: number;
	y: number;
	w?: number;
	h?: number;
	style: string;
	from?: string;
	to?: string;
}

export type Snapshot = Map<string, Entry>;

const CONTAINERS = new Set(["frame", "group"]);
const MOVE_THRESHOLD = 24;

/** A shape id as the model sees and uses it: without tldraw's `shape:` prefix. */
export const shortId = (id: string) => (id.startsWith("shape:") ? id.slice(6) : id);

/** Plain text of a tldraw rich text value (TipTap JSON). */
export function plainText(rt: any): string {
	if (!rt) return "";
	if (typeof rt === "string") return rt;
	const out: string[] = [];
	const walk = (n: any) => {
		if (!n) return;
		if (n.type === "text") out.push(n.text ?? "");
		else if (n.type === "hardBreak") out.push("\n");
		if (Array.isArray(n.content)) n.content.forEach(walk);
		if (n.type === "paragraph" || n.type === "heading" || n.type === "listItem") out.push("\n");
	};
	walk(rt);
	return out.join("").replace(/\n+$/, "");
}

const kindOf = (type: string | undefined) => (type === "geo" ? "box" : type === "arrow" ? "arrow" : (type ?? "shape"));
const r = (n: number | undefined) => Math.round(n ?? 0);
const q = (s: string) => JSON.stringify(s.length > 200 ? `${s.slice(0, 197)}...` : s);

/** Flatten the shapes on the board into entries keyed by short id. */
export function snapshot(records: Rec[]): Snapshot {
	const shapes = records.filter((x) => x.typeName === "shape");
	const ends = new Map<string, { start?: string; end?: string }>();
	for (const b of records.filter((x) => x.typeName === "binding" && x.type === "arrow")) {
		const e = ends.get(b.fromId!) ?? {};
		e[b.props?.terminal === "start" ? "start" : "end"] = b.toId;
		ends.set(b.fromId!, e);
	}
	const out: Snapshot = new Map();
	for (const s of shapes) {
		const p = s.props ?? {};
		const kind = kindOf(s.type);
		const style = [
			s.type === "geo" && p.geo && p.geo !== "rectangle" ? p.geo : "",
			p.color && p.color !== "black" && !(kind === "note" && p.color === "yellow") ? p.color : "",
			p.fill && p.fill !== "none" ? `fill:${p.fill}` : "",
			p.dash && p.dash !== "draw" ? p.dash : "",
		]
			.filter(Boolean)
			.join(" ");
		const e = ends.get(s.id) ?? {};
		const entry: Entry = {
			id: shortId(s.id),
			kind,
			byUser: !s.meta?.agent,
			text: kind === "frame" ? (p.name ?? "") : plainText(p.richText) || (s.type === "draw" ? "" : (p.text ?? "")),
			parent: s.parentId?.startsWith("shape:") ? shortId(s.parentId) : "",
			x: r(s.x),
			y: r(s.y),
			style,
		};
		if (p.w != null) {
			entry.w = r(p.w);
			entry.h = r((p.h ?? 0) + (p.growY ?? 0));
		}
		if (kind === "arrow") {
			entry.from = e.start ? shortId(e.start) : `(${r((s.x ?? 0) + (p.start?.x ?? 0))},${r((s.y ?? 0) + (p.start?.y ?? 0))})`;
			entry.to = e.end ? shortId(e.end) : `(${r((s.x ?? 0) + (p.end?.x ?? 0))},${r((s.y ?? 0) + (p.end?.y ?? 0))})`;
		}
		out.set(entry.id, entry);
	}
	return out;
}

/** One line for one shape, without indentation. */
export function entryLine(e: Entry): string {
	const who = e.byUser ? " (user)" : "";
	const style = e.style ? ` ${e.style}` : "";
	if (e.kind === "arrow") return `arrow ${e.id}${who} ${e.from} → ${e.to}${e.text ? ` ${q(e.text)}` : ""}${style}`;
	const box = e.w != null && e.kind !== "note" && e.kind !== "text" ? ` ${e.w}×${e.h}` : "";
	const text = e.text ? ` ${q(e.text)}` : e.kind === "draw" ? " (freehand)" : "";
	return `${e.kind} ${e.id}${who}${text} @${e.x},${e.y}${box}${style}`;
}

/** The whole board as an indented outline: frames contain their shapes, arrows last at each level. */
export function describe(view: BoardView, file?: string): string {
	const snap = snapshot(view.records);
	const children = new Map<string, Entry[]>();
	for (const e of snap.values()) {
		if (!children.has(e.parent)) children.set(e.parent, []);
		children.get(e.parent)!.push(e);
	}
	for (const list of children.values()) list.sort((a, b) => a.y - b.y || a.x - b.x);

	const counts: Record<string, number> = {};
	let theirs = 0;
	for (const e of snap.values()) {
		counts[e.kind] = (counts[e.kind] ?? 0) + 1;
		if (e.byUser) theirs++;
	}
	const summary = Object.entries(counts)
		.map(([k, n]) => `${n} ${k}${n === 1 ? "" : "s"}`)
		.join(", ");

	const lines = [`board${file ? ` ${file}` : ""}: ${summary || "empty"}${theirs ? ` · ${theirs} by the user` : ""}`];
	if (view.selected?.length) lines.push(`user's selection: ${view.selected.map(shortId).join(", ")}`);
	if (view.viewport) {
		const v = view.viewport;
		lines.push(`user's view: @${r(v.x)},${r(v.y)} ${r(v.w)}×${r(v.h)}`);
	}
	const walk = (parent: string, depth: number) => {
		const list = children.get(parent) ?? [];
		for (const e of [...list.filter((x) => x.kind !== "arrow"), ...list.filter((x) => x.kind === "arrow")]) {
			lines.push(`${"  ".repeat(depth)}${entryLine(e)}`);
			if (CONTAINERS.has(e.kind)) walk(e.id, depth + 1);
		}
	};
	walk("", 0);
	// Shapes whose parent is missing: don't hide them.
	for (const e of snap.values()) if (e.parent && !snap.has(e.parent)) lines.push(entryLine(e));
	return lines.join("\n");
}

export interface BoardDiff {
	added: Entry[];
	removed: Entry[];
	changed: { before: Entry; after: Entry }[];
	moved: { before: Entry; after: Entry }[];
}

/** What changed between two snapshots. A shape counts as moved only when its position changed noticeably. */
export function diff(before: Snapshot, after: Snapshot): BoardDiff {
	const d: BoardDiff = { added: [], removed: [], changed: [], moved: [] };
	for (const [id, a] of after) {
		const b = before.get(id);
		if (!b) d.added.push(a);
		else if (a.text !== b.text || a.style !== b.style || a.kind !== b.kind || a.from !== b.from || a.to !== b.to || a.parent !== b.parent || a.w !== b.w || a.h !== b.h)
			d.changed.push({ before: b, after: a });
		else if (Math.abs(a.x - b.x) > MOVE_THRESHOLD || Math.abs(a.y - b.y) > MOVE_THRESHOLD) d.moved.push({ before: b, after: a });
	}
	for (const [id, b] of before) if (!after.has(id)) d.removed.push(b);
	return d;
}

export const isEmptyDiff = (d: BoardDiff) => !d.added.length && !d.removed.length && !d.changed.length && !d.moved.length;

/** The diff as text for the model. */
export function describeDiff(d: BoardDiff): string {
	if (isEmptyDiff(d)) return "no changes since you last looked";
	const lines: string[] = [];
	const section = (title: string, items: string[]) => {
		if (items.length) lines.push(`${title}:`, ...items.map((x) => `  ${x}`));
	};
	section("added", d.added.map(entryLine));
	section(
		"changed",
		d.changed.map(({ before, after }) => {
			const bits: string[] = [];
			if (before.text !== after.text) bits.push(`text ${q(before.text)} → ${q(after.text)}`);
			if (before.parent !== after.parent) bits.push(`moved from ${before.parent || "page"} into ${after.parent || "page"}`);
			if (before.style !== after.style) bits.push(`style "${before.style}" → "${after.style}"`);
			if (before.from !== after.from || before.to !== after.to) bits.push(`now ${after.from} → ${after.to}`);
			if (before.w !== after.w || before.h !== after.h) bits.push(`resized to ${after.w}×${after.h}`);
			if (before.kind !== after.kind) bits.push(`was a ${before.kind}`);
			return `${entryLine(after)}  [${bits.join("; ")}]`;
		}),
	);
	section(
		"moved",
		d.moved.map(({ before, after }) => `${after.kind} ${after.id}${after.byUser ? " (user)" : ""}${after.text ? ` ${q(after.text)}` : ""} @${before.x},${before.y} → @${after.x},${after.y}`),
	);
	section("removed", d.removed.map(entryLine));
	return lines.join("\n");
}

/** Page-coordinate box around the shapes a diff touches (for a picture of "what I did"). */
export function diffBounds(d: BoardDiff): { x: number; y: number; w: number; h: number } | undefined {
	const items = [...d.added, ...d.changed.map((c) => c.after), ...d.moved.map((m) => m.after)].filter((e) => !e.parent && e.kind !== "arrow");
	if (!items.length) return undefined;
	const minX = Math.min(...items.map((e) => e.x));
	const minY = Math.min(...items.map((e) => e.y));
	const maxX = Math.max(...items.map((e) => e.x + (e.w ?? 200)));
	const maxY = Math.max(...items.map((e) => e.y + (e.h ?? 200)));
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
