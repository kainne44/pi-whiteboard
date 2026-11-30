// A local HTTP server for one board: serves the bundled page, pushes commands and status to it over SSE,
// takes command results, autosaves and handovers. Bound to 127.0.0.1; every data endpoint needs the token.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".svg": "image/svg+xml",
	".png": "image/png",
};
const MAX_BODY = 64 * 1024 * 1024;

interface Pending {
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

export type SignalHandler = (body: unknown) => Promise<void>;

export class BoardServer {
	readonly token = randomBytes(16).toString("hex");
	port = 0;
	file: string | undefined;
	onSignal: SignalHandler | undefined;
	private server: Server | undefined;
	private clients = new Map<string, ServerResponse>();
	private primary: string | undefined;
	private pending = new Map<string, Pending>();
	private heartbeat: ReturnType<typeof setInterval> | undefined;
	private waiters: (() => void)[] = [];
	/** Last status sent, replayed to a tab that connects later. */
	private lastStatus: unknown;

	private distDir: string;

	constructor(distDir: string) {
		this.distDir = distDir;
	}

	get url() {
		return `http://127.0.0.1:${this.port}/?t=${this.token}`;
	}

	get connected() {
		return this.primary !== undefined;
	}

	async start(): Promise<void> {
		if (this.server) return;
		const server = createServer((req, res) => this.handle(req, res).catch((e) => this.fail(res, 500, String(e))));
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => resolve());
		});
		this.server = server;
		this.port = (server.address() as { port: number }).port;
		this.heartbeat = setInterval(() => {
			for (const res of this.clients.values()) res.write(": ping\n\n");
		}, 15000);
	}

	/** Point the board at a file; an open tab reloads onto it. */
	setFile(file: string) {
		const changed = this.file !== file;
		this.file = file;
		if (changed) this.broadcast("reload", {});
	}

	waitForClient(ms: number): Promise<boolean> {
		if (this.connected) return Promise.resolve(true);
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				resolve(true);
			};
			const timer = setTimeout(() => {
				this.waiters = this.waiters.filter((w) => w !== done);
				resolve(false);
			}, ms);
			this.waiters.push(done);
		});
	}

	/** Run a command in the open tab and return its result. */
	command<T>(type: string, payload: unknown, ms = 30000): Promise<T> {
		const res = this.primary && this.clients.get(this.primary);
		if (!res) return Promise.reject(new Error("no whiteboard tab is open"));
		const id = randomUUID();
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`the whiteboard tab didn't answer within ${ms / 1000}s`));
			}, ms);
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
			send(res, "cmd", { id, type, payload });
		});
	}

	/** Fire-and-forget event to the open tab (status, reply, say). */
	notify(event: string, data: unknown) {
		if (event === "status") this.lastStatus = data;
		const res = this.primary && this.clients.get(this.primary);
		if (res) send(res, event, data);
	}

	close() {
		clearInterval(this.heartbeat);
		this.rejectPending("whiteboard server closed");
		for (const res of this.clients.values()) res.end();
		this.clients.clear();
		this.primary = undefined;
		this.server?.close();
		this.server = undefined;
	}

	private broadcast(event: string, data: unknown) {
		for (const res of this.clients.values()) send(res, event, data);
	}

	private rejectPending(reason: string) {
		for (const p of this.pending.values()) {
			clearTimeout(p.timer);
			p.reject(new Error(reason));
		}
		this.pending.clear();
	}

	private async handle(req: IncomingMessage, res: ServerResponse) {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		// DNS rebinding: refuse requests addressed to any other host name.
		const host = req.headers.host ?? "";
		if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return this.fail(res, 403, "bad host");
		const authed = url.searchParams.get("t") === this.token;
		const path = url.pathname;

		if (req.method === "GET" && (path === "/" || path === "/index.html")) return this.static(res, "index.html");
		if (req.method === "GET" && !["/doc", "/events"].includes(path)) return this.static(res, path.slice(1));
		if (!authed) return this.fail(res, 403, "bad token");

		if (req.method === "GET" && path === "/doc") {
			if (!this.file) return this.fail(res, 404, "no board open");
			const json = existsSync(this.file) ? readFileSync(this.file, "utf8") : null;
			res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
			return res.end(JSON.stringify({ file: this.file, json }));
		}

		if (req.method === "GET" && path === "/events") return this.events(req, res, url.searchParams.get("client") ?? randomUUID());

		if (req.method === "POST" && path === "/result") {
			const body = JSON.parse(await readBody(req));
			const p = this.pending.get(body.id);
			if (p) {
				this.pending.delete(body.id);
				clearTimeout(p.timer);
				if (body.ok) p.resolve(body.value);
				else p.reject(new Error(body.error ?? "command failed"));
			}
			res.writeHead(204);
			return res.end();
		}

		if (req.method === "POST" && path === "/save") {
			if (!this.file) return this.fail(res, 409, "no board open");
			const body = await readBody(req);
			JSON.parse(body); // refuse anything that isn't JSON
			mkdirSync(dirname(this.file), { recursive: true });
			const tmp = `${this.file}.${process.pid}.tmp`;
			writeFileSync(tmp, body);
			renameSync(tmp, this.file);
			res.writeHead(204);
			return res.end();
		}

		if (req.method === "POST" && path === "/signal") {
			if (!this.onSignal) return this.fail(res, 503, "pi isn't listening");
			await this.onSignal(JSON.parse(await readBody(req)));
			res.writeHead(204);
			return res.end();
		}

		return this.fail(res, 404, "not found");
	}

	private events(req: IncomingMessage, res: ServerResponse, id: string) {
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
		res.write(": connected\n\n");
		// The newest tab owns the board; an older one stops saving.
		if (this.primary && this.primary !== id) {
			const old = this.clients.get(this.primary);
			if (old) send(old, "superseded", {});
		}
		this.clients.set(id, res);
		this.primary = id;
		if (this.lastStatus) send(res, "status", this.lastStatus);
		for (const w of this.waiters.splice(0)) w();
		req.on("close", () => {
			this.clients.delete(id);
			if (this.primary === id) {
				this.primary = undefined;
				this.rejectPending("the whiteboard tab was closed");
			}
		});
	}

	private static(res: ServerResponse, rel: string) {
		const file = normalize(join(this.distDir, rel));
		if (!file.startsWith(this.distDir + sep) || !existsSync(file) || !statSync(file).isFile()) return this.fail(res, 404, "not found");
		res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
		res.end(readFileSync(file));
	}

	private fail(res: ServerResponse, code: number, msg: string) {
		if (res.headersSent) return res.end();
		res.writeHead(code, { "content-type": "text/plain" });
		res.end(msg);
	}
}

function send(res: ServerResponse, event: string, data: unknown) {
	res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function readBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on("data", (c: Buffer) => {
			size += c.length;
			if (size > MAX_BODY) {
				reject(new Error("body too large"));
				req.destroy();
			} else chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}
