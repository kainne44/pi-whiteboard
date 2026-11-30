// pi-whiteboard: a shared tldraw whiteboard for brainstorming with pi.
//
// whiteboard_open serves a tldraw page on 127.0.0.1 and opens it on a .tldr file. pi edits the board with
// high-level ops (whiteboard_edit), reads it as text (whiteboard_read) and looks at it (whiteboard_look). The
// user hands the board over explicitly: the Done button, Ask, or an @pi note. Each handover becomes a user
// message with what changed since pi last looked, the selection and a picture. While pi works the board
// shows a status; when a turn that involved the board ends, pi's reply is shown on the board.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type BoardView, type Snapshot, describe, describeDiff, diff, snapshot } from "../shared/board.ts";
import { type HandoverKind, handoverText } from "../shared/handover.ts";
import { ARRANGEMENTS, COLORS, DASHES, FILLS, FONTS, GEOS, type LookResult, OP_KINDS, type Op, type OpsResult, SIZES } from "../shared/ops.ts";
import { BoardServer } from "./server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, "..", "web", "dist");
const CONNECT_MS = 30000;
const MAX_VIEW = 12000;
const LOOK_DEFAULT = 1600;
const LOOK_MAX = 4000;
const DEFAULT_FILE = "whiteboard.tldr";

const OpSchema = Type.Object({
	op: StringEnum(OP_KINDS, {
		description:
			"note: sticky note · box: labelled shape · text: free text · frame: titled area · connect: arrow between two shapes · move: reposition/reparent shapes · style: restyle shapes · delete: remove shapes · arrange: lay out shapes · cluster: group shapes into titled frames",
	}),
	id: Type.Optional(Type.String({ description: "Stable id you choose (e.g. 'idea-pricing'); reuse it to update. For the user's shapes use the id shown by whiteboard_read. connect defaults to '<from>-><to>'." })),
	text: Type.Optional(Type.String({ description: "note/text content; box label; frame title. \\n for line breaks." })),
	label: Type.Optional(Type.String({ description: "alias of text for box, frame and connect labels" })),
	x: Type.Optional(Type.Number({ description: "x within the parent (frame or page). Omit to auto-place near related content." })),
	y: Type.Optional(Type.Number()),
	w: Type.Optional(Type.Number()),
	h: Type.Optional(Type.Number()),
	parent: Type.Optional(Type.String({ description: "frame id to put the shape in, or 'page'" })),
	geo: Type.Optional(StringEnum(GEOS, { description: "box shape (default rectangle)" })),
	color: Type.Optional(StringEnum(COLORS)),
	fill: Type.Optional(StringEnum(FILLS)),
	dash: Type.Optional(StringEnum(DASHES)),
	size: Type.Optional(StringEnum(SIZES)),
	font: Type.Optional(StringEnum(FONTS)),
	from: Type.Optional(Type.String({ description: "connect: source shape id" })),
	to: Type.Optional(Type.String({ description: "connect: target shape id" })),
	bend: Type.Optional(Type.Number({ description: "connect: curvature (0 straight)" })),
	dx: Type.Optional(Type.Number({ description: "move: shift right by this much" })),
	dy: Type.Optional(Type.Number({ description: "move: shift down by this much" })),
	ids: Type.Optional(Type.Array(Type.String(), { description: "move/style/delete/arrange: the shapes" })),
	frame: Type.Optional(Type.String({ description: "arrange: lay out this frame's contents" })),
	as: Type.Optional(StringEnum(ARRANGEMENTS, { description: "arrange: grid (default), row, column, or flow (layered along arrows)" })),
	direction: Type.Optional(StringEnum(["right", "down"] as const, { description: "arrange flow direction" })),
	gap: Type.Optional(Type.Number()),
	columns: Type.Optional(Type.Number({ description: "arrange grid: columns" })),
	groups: Type.Optional(
		Type.Array(
			Type.Object({
				label: Type.String({ description: "theme title" }),
				ids: Type.Array(Type.String(), { description: "shapes in this theme" }),
				id: Type.Optional(Type.String({ description: "frame id; default 'theme-<label in kebab-case>', e.g. 'theme-quick-wins'. Use it to connect or update the group." })),
				color: Type.Optional(StringEnum(COLORS)),
			}),
			{ description: "cluster: one frame per group; the shapes move into it and are arranged in a grid; frames are placed in a row" },
		),
	),
});

interface SignalBody {
	kind: HandoverKind;
	text?: string;
	noteId?: string;
	view: BoardView;
	image?: { data: string; mimeType?: string };
}

export default function (pi: ExtensionAPI) {
	let server: BoardServer | undefined;
	let cwd = process.cwd();
	/** The board as pi last saw it: the baseline for "what changed". */
	let seen: Snapshot | undefined;
	let busy = false;
	/** This run involved the board (a handover or a whiteboard tool), so mirror the reply onto it. */
	let boardRun = false;

	const shown = (file: string) => {
		const rel = relative(cwd, file);
		return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : file;
	};
	const clip = (text: string) => (text.length > MAX_VIEW ? `${text.slice(0, MAX_VIEW)}\n... (${text.length - MAX_VIEW} more characters; the board is large)` : text);

	async function ensureServer() {
		if (!existsSync(join(DIST, "app.js"))) throw new Error(`the whiteboard page isn't built: run \`npm install && npm run build\` in ${join(here, "..")}`);
		if (!server) {
			server = new BoardServer(DIST);
			server.onSignal = handover;
		}
		await server.start();
		return server;
	}

	function openBrowser(url: string) {
		// PI_WHITEBOARD_BROWSER: a command to open the page with (e.g. a headless Chrome wrapper in tests), or "none".
		const custom = process.env.PI_WHITEBOARD_BROWSER;
		if (custom === "none") return;
		if (custom) {
			execFile(custom, [url], () => {});
			return;
		}
		if (process.platform === "darwin") execFile("open", [url], () => {});
		else if (process.platform === "win32") execFile("cmd", ["/c", "start", "", url], () => {});
		else execFile("xdg-open", [url], () => {});
	}

	async function open(path: string | undefined, forceBrowser: boolean) {
		const s = await ensureServer();
		let file = resolve(cwd, path || s.file || DEFAULT_FILE);
		if (!/\.tldr$/i.test(file)) file += ".tldr";
		if (file !== s.file) seen = undefined;
		s.setFile(file);
		if (forceBrowser || !s.connected) openBrowser(s.url);
		const ok = await s.waitForClient(CONNECT_MS);
		return { s, file, ok };
	}

	async function readView(s: BoardServer): Promise<BoardView> {
		if (s.connected) return s.command<BoardView>("records", {});
		const json = s.file && existsSync(s.file) ? JSON.parse(readFileSync(s.file, "utf8")) : { records: [] };
		return { records: json.records ?? [] };
	}

	/** A tab must be open to edit or look; open the current board if it isn't. */
	async function requireTab() {
		if (!server?.file) throw new Error("no whiteboard is open: call whiteboard_open first");
		if (!server.connected) {
			openBrowser(server.url);
			if (!(await server.waitForClient(CONNECT_MS))) throw new Error(`the whiteboard tab didn't connect; open ${server.url}`);
		}
		return server;
	}

	function status() {
		server?.notify("status", { busy });
	}

	async function handover(raw: unknown) {
		const body = raw as SignalBody;
		if (!body || !["done", "ask", "mention"].includes(body.kind) || !Array.isArray(body.view?.records)) throw new Error("bad handover");
		const now = snapshot(body.view.records);
		const selected = body.view.selected ?? [];
		const selection = selected.map((id) => now.get(id.replace(/^shape:/, ""))).filter((e) => e !== undefined);
		const text = handoverText({
			kind: body.kind,
			text: body.text,
			noteId: body.noteId,
			selected,
			selection,
			diff: diff(seen ?? new Map(), now),
			file: server?.file ? shown(server.file) : undefined,
			hasImage: !!body.image,
		});
		seen = now;
		boardRun = true;
		const content = body.image
			? [
					{ type: "text" as const, text },
					{ type: "image" as const, data: body.image.data, mimeType: body.image.mimeType ?? "image/png" },
				]
			: text;
		if (busy) pi.sendUserMessage(content, { deliverAs: "followUp" });
		else pi.sendUserMessage(content);
		server?.notify("status", { busy: true, queued: busy });
	}

	pi.on("session_start", (_e, ctx) => {
		cwd = ctx.cwd;
	});
	pi.on("session_shutdown", () => {
		server?.close();
		server = undefined;
	});
	pi.on("agent_start", () => {
		busy = true;
		status();
	});
	pi.on("tool_execution_start", (event) => {
		if (event.toolName.startsWith("whiteboard_")) boardRun = true;
	});
	pi.on("agent_end", (event) => {
		if (!boardRun || !server?.connected) return;
		const last = event.messages.toReversed().find((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((c) => c.type === "text" && c.text.trim()));
		if (!last || last.role !== "assistant") return;
		const text = last.content
			.filter((c) => c.type === "text")
			.map((c) => (c as { text: string }).text)
			.join("\n")
			.trim();
		if (text) server.notify("reply", { text });
	});
	pi.on("agent_settled", () => {
		busy = false;
		boardRun = false;
		status();
	});

	pi.registerTool({
		name: "whiteboard_open",
		label: "Whiteboard",
		description: `Open a shared tldraw whiteboard in the user's browser on a .tldr file (default ${DEFAULT_FILE} in the working directory, created if missing) and return the board as text. The user and pi both edit it; it autosaves.`,
		promptSnippet: "Open a shared whiteboard in the browser to brainstorm or sketch with the user",
		promptGuidelines: [
			"Use whiteboard_open when the user wants to brainstorm, sketch, map ideas or think visually together; then build on the board with whiteboard_edit instead of long text.",
			"Messages starting with [whiteboard] are handovers from the user's board: 'I'm done' means review what changed and respond on the board; '@pi note <id>' is a request written on that note, so do it or put a reply note next to it (id '<id>-reply', connected to it); otherwise answer the question about their selection.",
			"On the whiteboard, keep notes short (a few words to one sentence), build on the user's shapes rather than redrawing them, use whiteboard_edit's say for a one-line summary of what you did, and keep your final text reply brief because it is shown on the board.",
		],
		parameters: Type.Object({
			file: Type.Optional(Type.String({ description: `Path to the .tldr file (default: the open board, else ${DEFAULT_FILE})` })),
		}),
		async execute(_id, params) {
			const { s, file, ok } = await open(params.file, true);
			const view = await readView(s);
			seen = snapshot(view.records);
			const head = ok ? `Opened ${shown(file)} at ${s.url}` : `Started ${s.url} for ${shown(file)}, but no tab connected yet; ask the user to open that URL.`;
			return { content: [{ type: "text", text: `${head}\n\n${clip(describe(view, shown(file)))}` }], details: { file, url: s.url } };
		},
	});

	pi.registerTool({
		name: "whiteboard_edit",
		label: "Whiteboard edit",
		description:
			"Change the whiteboard with a list of ops, applied in order as one undo step; shapes you create or change are highlighted for the user. Every op upserts by id. Returns what changed and the board afterwards.",
		parameters: Type.Object({
			ops: Type.Array(OpSchema, { description: "Operations to apply in order" }),
			say: Type.Optional(Type.String({ description: "A one-line message shown on the board, e.g. 'Grouped your notes into 4 themes'" })),
		}),
		async execute(_id, params) {
			const s = await requireTab();
			const ops = (params.ops as Op[]).map((op) => ({ ...op, text: op.text ?? op.label, label: op.label ?? op.text }));
			const result = await s.command<OpsResult>("ops", { ops, say: params.say });
			const view = await readView(s);
			seen = snapshot(view.records);
			const parts = [result.lines.join("\n") || "no changes"];
			if (result.warnings.length) parts.push(`warnings:\n${result.warnings.map((w) => `- ${w}`).join("\n")}`);
			parts.push(clip(describe(view, s.file ? shown(s.file) : undefined)));
			return { content: [{ type: "text", text: parts.join("\n\n") }], details: { ...result, file: s.file } };
		},
	});

	pi.registerTool({
		name: "whiteboard_read",
		label: "Whiteboard read",
		description: "Describe the whiteboard as text: every frame, box, note, text, arrow and freehand drawing with id, text, position and style; the user's shapes are marked (user). Includes the user's selection, their view, and what changed since you last looked.",
		parameters: Type.Object({}),
		async execute() {
			if (!server?.file) throw new Error("no whiteboard is open: call whiteboard_open first");
			const view = await readView(server);
			const now = snapshot(view.records);
			const changes = seen ? describeDiff(diff(seen, now)) : "";
			seen = now;
			const text = clip(describe(view, shown(server.file))) + (changes ? `\n\nsince you last looked: ${changes.includes("\n") ? `\n${changes}` : changes}` : "");
			return { content: [{ type: "text", text: server.connected ? text : `(no tab open; read from the saved file)\n${text}` }], details: { file: server.file } };
		},
	});

	pi.registerTool({
		name: "whiteboard_look",
		label: "Whiteboard look",
		description: "Look at the whiteboard: renders the whole board, some shapes, a region, or what the user is currently viewing to a PNG. Use it to see freehand drawings and check layout.",
		parameters: Type.Object({
			ids: Type.Optional(Type.Array(Type.String(), { description: "Shapes or frames to capture" })),
			region: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number(), w: Type.Number(), h: Type.Number() }, { description: "Area in page coordinates" })),
			viewport: Type.Optional(Type.Boolean({ description: "Capture what the user is looking at" })),
			maxSize: Type.Optional(Type.Number({ description: `Longest side in pixels (default ${LOOK_DEFAULT}, max ${LOOK_MAX})` })),
		}),
		async execute(_id, params) {
			const s = await requireTab();
			const maxSize = Math.max(200, Math.min(LOOK_MAX, params.maxSize ?? LOOK_DEFAULT));
			const shot = await s.command<LookResult>("look", { ids: params.ids, region: params.region, viewport: params.viewport, maxSize });
			const b = shot.bounds;
			return {
				content: [
					{ type: "text", text: `${shot.width}×${shot.height} px of @${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)} (${shot.shapes} shapes)` },
					{ type: "image", data: shot.data, mimeType: "image/png" },
				],
				details: { bounds: b },
			};
		},
	});

	pi.registerCommand("whiteboard", {
		description: `Open the shared whiteboard in the browser (/whiteboard [file.tldr], default ${DEFAULT_FILE})`,
		handler: async (args, ctx) => {
			try {
				const { s, file, ok } = await open(args.trim() || undefined, true);
				if (!seen) seen = snapshot((await readView(s)).records);
				ctx.ui.notify(ok ? `Whiteboard: ${shown(file)}` : `Whiteboard: open ${s.url}`, ok ? "info" : "warning");
			} catch (e) {
				ctx.ui.notify(`Whiteboard: ${e instanceof Error ? e.message : String(e)}`, "error");
			}
		},
	});
}
