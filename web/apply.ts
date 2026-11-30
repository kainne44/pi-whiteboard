// Applies pi's board operations to the live tldraw editor, as one undo step.
import { type Editor, type TLParentId, type TLShape, type TLShapeId, createShapeId, toRichText } from "tldraw";
import type { Op, OpsResult } from "../shared/ops.ts";

const PAD = 40;
const GAP = 40;
const sid = (id: string) => (id.startsWith("shape:") ? (id as TLShapeId) : createShapeId(id));
const short = (id: string) => (id.startsWith("shape:") ? id.slice(6) : id);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "group";

function defined<T extends object>(o: T): Partial<T> {
	return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Width for a box label: wide enough for the longest line, within reason. Height grows with the text. */
function boxWidth(label: string) {
	const longest = Math.max(...label.split("\n").map((l) => l.length), 1);
	return Math.max(140, Math.min(360, longest * 10 + 48));
}

export function applyOps(editor: Editor, ops: Op[]): OpsResult {
	const lines: string[] = [];
	const warnings: string[] = [];
	const touched = new Set<TLShapeId>();
	const pageId = editor.getCurrentPageId();
	const contentBefore = editor.getCurrentPageBounds();
	/** New shapes without a position, placed after all ops run. */
	const unplaced: { id: TLShapeId; near?: TLShapeId }[] = [];
	const fitFrames = new Set<TLShapeId>();

	const get = (id: string | undefined) => (id ? editor.getShape(sid(id)) : undefined);
	const size = (id: TLShapeId) => {
		const b = editor.getShapeGeometry(id).bounds;
		return { w: b.w, h: b.h };
	};
	const need = (op: Op, ...keys: (keyof Op)[]) => {
		const missing = keys.filter((k) => op[k] === undefined || op[k] === "");
		if (missing.length) warnings.push(`${op.op}${op.id ? ` ${op.id}` : ""}: needs ${missing.join(", ")}; skipped`);
		return missing.length === 0;
	};
	const existingIds = (op: Op, list: string[] | undefined): TLShapeId[] => {
		const ids = (list ?? (op.id ? [op.id] : [])).map(sid);
		const missing = ids.filter((i) => !editor.getShape(i));
		if (missing.length) warnings.push(`${op.op}: not on the board: ${missing.map(short).join(", ")}`);
		return ids.filter((i) => editor.getShape(i));
	};

	const parentFor = (op: Op, existing?: TLShape): TLParentId => {
		if (op.parent === undefined) return existing?.parentId ?? pageId;
		if (op.parent === "" || op.parent === "page") return pageId;
		const p = get(op.parent);
		if (!p || p.type !== "frame") {
			warnings.push(`${op.id}: parent "${op.parent}" isn't a frame on the board; put at top level`);
			return existing?.parentId ?? pageId;
		}
		return p.id;
	};

	// Create, or update only what the op names. A shape of another type with the same id is replaced.
	const upsert = (op: Op, type: string, props: Record<string, unknown>) => {
		const id = sid(op.id!);
		let existing = editor.getShape(id);
		if (existing && existing.type !== type) {
			warnings.push(`${op.id}: was a ${existing.type}, replaced with a ${op.op}`);
			editor.deleteShapes([id]);
			existing = undefined;
		}
		const parentId = parentFor(op, existing);
		if (existing) {
			if (parentId !== existing.parentId) editor.reparentShapes([id], parentId);
			editor.updateShape({ id, type, ...defined({ x: op.x, y: op.y }), props: defined(props) } as never);
			lines.push(`updated ${op.op} ${op.id}`);
		} else {
			editor.createShape({ id, type, parentId, x: op.x ?? 0, y: op.y ?? 0, props: defined(props), meta: { agent: true } } as never);
			if (op.x === undefined || op.y === undefined) unplaced.push({ id, near: op.parent ? undefined : nearOf(op) });
			lines.push(`created ${op.op} ${op.id}`);
		}
		touched.add(id);
		return id;
	};

	// A reply to an @pi note ("<id>-reply") goes next to the note unless placed explicitly.
	const nearOf = (op: Op): TLShapeId | undefined => {
		const m = op.id?.match(/^(.*)-reply$/);
		const target = m && get(m[1]);
		return target ? target.id : undefined;
	};

	editor.markHistoryStoppingPoint("pi whiteboard ops");
	editor.run(() => {
		for (const op of ops) {
			switch (op.op) {
				case "note":
					if (need(op, "id")) upsert(op, "note", { richText: op.text !== undefined ? toRichText(op.text) : undefined, color: op.color, size: op.size, font: op.font });
					break;
				case "box": {
					if (!need(op, "id")) break;
					const isNew = !get(op.id);
					const label = op.label ?? op.text;
					upsert(op, "geo", {
						geo: op.geo ?? (isNew ? "rectangle" : undefined),
						richText: label !== undefined ? toRichText(label) : undefined,
						w: op.w ?? (isNew || label !== undefined ? boxWidth(label ?? "") : undefined),
						h: op.h ?? (isNew ? 80 : undefined),
						color: op.color,
						fill: op.fill ?? (isNew ? "semi" : undefined),
						dash: op.dash,
						size: op.size ?? (isNew ? "s" : undefined),
						font: op.font ?? (isNew ? "sans" : undefined),
					});
					break;
				}
				case "text":
					if (need(op, "id")) upsert(op, "text", { richText: op.text !== undefined ? toRichText(op.text) : undefined, color: op.color, size: op.size, font: op.font, autoSize: true });
					break;
				case "frame": {
					if (!need(op, "id")) break;
					const isNew = !get(op.id);
					const id = upsert(op, "frame", { name: op.label ?? op.text, w: op.w ?? (isNew ? 360 : undefined), h: op.h ?? (isNew ? 240 : undefined), color: op.color });
					if (isNew && op.w === undefined && op.h === undefined) editor.updateShape({ id, type: "frame", meta: { agent: true, fit: true } } as never);
					break;
				}
				case "connect":
					connect(op);
					break;
				case "move": {
					for (const id of existingIds(op, op.ids)) {
						const s = editor.getShape(id)!;
						if (op.parent !== undefined) {
							const p = parentFor({ ...op, id: short(id) }, s);
							if (p !== s.parentId) editor.reparentShapes([id], p);
						}
						const cur = editor.getShape(id)!;
						const x = op.x ?? cur.x + (op.dx ?? 0);
						const y = op.y ?? cur.y + (op.dy ?? 0);
						editor.updateShape({ id, type: cur.type, x, y } as never);
						touched.add(id);
						if (cur.parentId !== pageId) fitFrames.add(cur.parentId as TLShapeId);
					}
					lines.push(`moved ${(op.ids ?? [op.id]).join(", ")}`);
					break;
				}
				case "style": {
					const props = defined({ color: op.color, fill: op.fill, dash: op.dash, size: op.size, font: op.font, geo: op.geo });
					for (const id of existingIds(op, op.ids)) {
						const s = editor.getShape(id)!;
						const allowed = Object.fromEntries(Object.entries(props).filter(([k]) => k in (s.props as object)));
						editor.updateShape({ id, type: s.type, props: allowed } as never);
						touched.add(id);
					}
					lines.push(`styled ${(op.ids ?? [op.id]).join(", ")}`);
					break;
				}
				case "delete": {
					const ids = existingIds(op, op.ids);
					const frames = ids.filter((i) => editor.getSortedChildIdsForParent(i).length);
					if (frames.length) warnings.push(`delete: also removed the contents of ${frames.map(short).join(", ")}`);
					editor.deleteShapes(ids);
					for (const i of ids) touched.delete(i);
					if (ids.length) lines.push(`deleted ${ids.map(short).join(", ")}`);
					break;
				}
				case "arrange":
					arrange(op);
					break;
				case "cluster":
					cluster(op);
					break;
				default:
					warnings.push(`unknown op ${JSON.stringify((op as Op).op)}; skipped`);
			}
		}
		place();
		for (const f of fitFrames) fit(f);
	});

	return { lines, warnings, touched: [...touched].filter((i) => editor.getShape(i)).map(short) };

	// ---------- arrows ----------
	function connect(op: Op) {
		const key = op.id ?? (op.from && op.to ? `${op.from}->${op.to}` : "");
		if (!key) {
			warnings.push("connect: needs from and to (or an id to update); skipped");
			return;
		}
		const id = sid(key);
		const existing = editor.getShape(id);
		if (!existing && !need(op, "from", "to")) return;
		const ends = existing ? Object.fromEntries(editor.getBindingsFromShape(existing.id, "arrow").map((b) => [(b.props as { terminal: string }).terminal, b.toId])) : {};
		const fromId = op.from ? sid(op.from) : (ends.start as TLShapeId | undefined);
		const toId = op.to ? sid(op.to) : (ends.end as TLShapeId | undefined);
		for (const [end, s] of [["from", fromId], ["to", toId]] as const) {
			if (s && !editor.getShape(s)) {
				warnings.push(`connect ${key}: ${end} "${short(s)}" isn't on the board; skipped`);
				return;
			}
		}
		const label = op.label ?? op.text;
		const props = defined({ richText: label !== undefined ? toRichText(label) : undefined, color: op.color, dash: op.dash, size: op.size, bend: op.bend });
		if (existing && existing.type !== "arrow") editor.deleteShapes([id]);
		if (!editor.getShape(id)) {
			editor.createShape({ id, type: "arrow", parentId: pageId, x: 0, y: 0, props: { start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, size: "s", ...props }, meta: { agent: true } } as never);
			lines.push(`created connect ${key}`);
		} else {
			editor.updateShape({ id, type: "arrow", props } as never);
			lines.push(`updated connect ${key}`);
		}
		touched.add(id);
		if (op.from || op.to || !existing) {
			const old = editor.getBindingsFromShape(id, "arrow");
			if (old.length) editor.deleteBindings(old);
			const bind = (terminal: "start" | "end", target: TLShapeId) => ({
				type: "arrow" as const,
				fromId: id,
				toId: target,
				props: { terminal, normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false },
			});
			editor.createBindings([bind("start", fromId!), bind("end", toId!)] as never);
		}
	}

	// ---------- placement ----------
	/** Where new top-level content goes: below everything that was on the board, or at the origin. */
	function freeSpot() {
		const b = contentBefore;
		return b ? { x: b.minX, y: b.maxY + 120 } : { x: 0, y: 0 };
	}

	function place() {
		// Next to a target (replies): to its right, stacked if several.
		const offsets = new Map<TLShapeId, number>();
		for (const { id, near } of unplaced.filter((u) => u.near)) {
			const t = editor.getShapePageBounds(near!);
			if (!t) continue;
			const dy = offsets.get(near!) ?? 0;
			const pt = editor.getPointInParentSpace(id, { x: t.maxX + 60, y: t.minY + dy });
			editor.updateShape({ id, type: editor.getShape(id)!.type, x: pt.x, y: pt.y } as never);
			offsets.set(near!, dy + size(id).h + 20);
		}
		// Everything else: a grid per container, below what's already there.
		const byParent = new Map<TLParentId, TLShapeId[]>();
		for (const { id } of unplaced.filter((u) => !u.near)) {
			const p = editor.getShape(id)!.parentId;
			byParent.set(p, [...(byParent.get(p) ?? []), id]);
		}
		for (const [parent, list] of byParent) {
			const onPage = parent === pageId;
			const others = editor.getSortedChildIdsForParent(parent).filter((k) => !list.includes(k) && editor.getShape(k)!.type !== "arrow");
			let origin = onPage ? freeSpot() : { x: PAD, y: PAD };
			if (!onPage && others.length) origin = { x: PAD, y: Math.max(...others.map((k) => editor.getShape(k)!.y + size(k).h)) + GAP };
			grid(list, origin, Math.min(4, Math.ceil(Math.sqrt(list.length))));
			if (!onPage) fitFrames.add(parent as TLShapeId);
		}
		// Frames pi created without a size grow to fit their contents.
		// Only frames this batch touched, so a frame the user resized keeps its size.
		const parents = new Set([...touched].map((t) => editor.getShape(t)?.parentId));
		for (const s of editor.getCurrentPageShapes()) if (s.type === "frame" && s.meta?.fit === true && (touched.has(s.id) || parents.has(s.id))) fitFrames.add(s.id);
	}

	function grid(ids: TLShapeId[], origin: { x: number; y: number }, columns: number, gap = GAP) {
		let x = origin.x;
		let y = origin.y;
		let rowH = 0;
		ids.forEach((id, i) => {
			if (i && i % columns === 0) {
				x = origin.x;
				y += rowH + gap;
				rowH = 0;
			}
			const s = size(id);
			editor.updateShape({ id, type: editor.getShape(id)!.type, x, y } as never);
			x += s.w + gap;
			rowH = Math.max(rowH, s.h);
		});
	}

	function arrange(op: Op) {
		let ids = op.ids?.length ? existingIds(op, op.ids) : op.frame ? editor.getSortedChildIdsForParent(sid(op.frame)) : [];
		ids = ids.filter((id) => editor.getShape(id)?.type !== "arrow");
		if (!ids.length) {
			warnings.push("arrange: no shapes to arrange (give ids or frame)");
			return;
		}
		const parent = editor.getShape(ids[0])!.parentId;
		ids = ids.filter((id) => editor.getShape(id)!.parentId === parent);
		const origin =
			op.x !== undefined && op.y !== undefined
				? { x: op.x, y: op.y }
				: op.frame
					? { x: PAD, y: PAD }
					: { x: Math.min(...ids.map((i) => editor.getShape(i)!.x)), y: Math.min(...ids.map((i) => editor.getShape(i)!.y)) };
		const gap = op.gap ?? GAP;
		const how = op.as ?? "grid";
		// Keep the reading order the user sees.
		const order = [...ids].sort((a, b) => editor.getShape(a)!.y - editor.getShape(b)!.y || editor.getShape(a)!.x - editor.getShape(b)!.x);
		if (how === "row") grid(order, origin, order.length, gap);
		else if (how === "column") grid(order, origin, 1, gap);
		else if (how === "flow") flow(order, origin, gap, op.direction ?? "right");
		else grid(order, origin, op.columns ?? Math.min(4, Math.ceil(Math.sqrt(order.length))), gap);
		for (const i of ids) touched.add(i);
		if (parent !== pageId) fitFrames.add(parent as TLShapeId);
		lines.push(`arranged ${ids.length} shapes as ${how}`);
	}

	/** Layered layout along the arrows between the shapes: rank by longest path, then stack the ranks. */
	function flow(ids: TLShapeId[], origin: { x: number; y: number }, gap: number, direction: "right" | "down") {
		const set = new Set(ids);
		const preds = new Map<TLShapeId, TLShapeId[]>(ids.map((i) => [i, []]));
		for (const a of editor.getCurrentPageShapes().filter((s) => s.type === "arrow")) {
			const b = Object.fromEntries(editor.getBindingsFromShape(a.id, "arrow").map((x) => [(x.props as { terminal: string }).terminal, x.toId as TLShapeId]));
			if (b.start && b.end && set.has(b.start) && set.has(b.end) && b.start !== b.end) preds.get(b.end)!.push(b.start);
		}
		const rank = new Map<TLShapeId, number>();
		const visiting = new Set<TLShapeId>();
		const rankOf = (n: TLShapeId): number => {
			if (rank.has(n)) return rank.get(n)!;
			if (visiting.has(n)) return 0; // a cycle: break it here
			visiting.add(n);
			const r = Math.max(-1, ...preds.get(n)!.map(rankOf)) + 1;
			visiting.delete(n);
			rank.set(n, r);
			return r;
		};
		const ranks: TLShapeId[][] = [];
		for (const n of ids) (ranks[rankOf(n)] ??= []).push(n);
		const right = direction === "right";
		let along = 0;
		for (const r of ranks.filter(Boolean)) {
			let across = 0;
			const thick = Math.max(...r.map((n) => (right ? size(n).w : size(n).h)));
			for (const n of r) {
				const s = size(n);
				const [x, y] = right ? [origin.x + along, origin.y + across] : [origin.x + across, origin.y + along];
				editor.updateShape({ id: n, type: editor.getShape(n)!.type, x, y } as never);
				across += (right ? s.h : s.w) + gap;
			}
			along += thick + gap * 2.5;
		}
	}

	/** Affinity mapping: a frame per group, its shapes moved in and laid out, the frames in a row. */
	function cluster(op: Op) {
		if (!op.groups?.length) {
			warnings.push("cluster: needs groups");
			return;
		}
		const all = op.groups.flatMap((g) => existingIds(op, g.ids));
		const bounds = all.length ? editor.getShapesPageBounds(all) : undefined;
		const start = op.x !== undefined && op.y !== undefined ? { x: op.x, y: op.y } : bounds ? { x: bounds.minX, y: bounds.minY } : freeSpot();
		let x = start.x;
		const frameIds: string[] = [];
		for (const g of op.groups) {
			const fid = sid(g.id ?? `theme-${slug(g.label)}`);
			if (!editor.getShape(fid)) editor.createShape({ id: fid, type: "frame", parentId: pageId, x, y: start.y, props: { name: g.label, w: 300, h: 200, ...defined({ color: g.color }) }, meta: { agent: true, fit: true } } as never);
			else editor.updateShape({ id: fid, type: "frame", x, y: start.y, props: { name: g.label } } as never);
			const members = existingIds(op, g.ids).filter((i) => i !== fid);
			if (members.length) editor.reparentShapes(members, fid);
			grid(members, { x: PAD, y: PAD }, Math.min(3, Math.ceil(Math.sqrt(members.length))), 24);
			fit(fid);
			frameIds.push(`${short(fid)} "${g.label}"`);
			touched.add(fid);
			for (const m of members) touched.add(m);
			x += size(fid).w + 60;
		}
		lines.push(`clustered ${all.length} shapes into ${op.groups.length} groups: ${op.groups.map((g) => g.label).join(", ")} (frame ids: ${frameIds.join(", ")})`);
	}

	function fit(id: TLShapeId) {
		const f = editor.getShape(id);
		if (!f || f.type !== "frame") return;
		const kids = editor.getSortedChildIdsForParent(f.id).map((k) => editor.getShape(k)!).filter((k) => k.type !== "arrow");
		if (!kids.length) return;
		const box = kids.map((k) => ({ k, ...size(k.id) }));
		const minX = Math.min(...box.map((b) => b.k.x));
		const minY = Math.min(...box.map((b) => b.k.y));
		const dx = PAD - minX;
		const dy = PAD - minY;
		if (dx || dy) for (const { k } of box) editor.updateShape({ id: k.id, type: k.type, x: k.x + dx, y: k.y + dy } as never);
		const w = Math.max(...box.map((b) => b.k.x + dx + b.w)) + PAD;
		const h = Math.max(...box.map((b) => b.k.y + dy + b.h)) + PAD;
		// Keep the contents where they were on the page: shift the frame by what the children moved.
		editor.updateShape({ id: f.id, type: "frame", x: f.x - dx, y: f.y - dy, props: { w, h } } as never);
	}
}
