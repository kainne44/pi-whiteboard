// The dock over the board: pi's status, Done and Ask, the Ask box, toasts, and pi's replies.
import { useEffect, useRef, useState } from "react";
import { type DockState, setState, useDock } from "./state.ts";

const mac = navigator.platform.toLowerCase().includes("mac");
const mod = mac ? "⌘" : "Ctrl+";

export interface DockActions {
	done(): void;
	ask(question: string): void;
}

const OFFLINE = { connecting: "connecting…", lost: "pi disconnected, retrying…", superseded: "open in another tab", live: "" };

function statusLabel(s: DockState) {
	if (s.connection !== "live") return OFFLINE[s.connection];
	if (!s.busy) return "pi is ready";
	return s.queued ? "queued for pi" : "pi is working…";
}

function statusClass(s: DockState) {
	if (s.connection !== "live") return "off";
	return s.busy ? "busy" : "idle";
}

export function Dock({ actions }: { actions: DockActions }) {
	const s = useDock();
	const live = s.connection === "live";
	const label = statusLabel(s);
	return (
		<>
			<div className="pw-dock" onPointerDown={(e) => e.stopPropagation()}>
				<span className={`pw-status ${statusClass(s)}`} title={s.file}>
					<i />
					{label}
				</span>
				<label className="pw-pic" title="Attach a picture of the area when handing over">
					<input type="checkbox" checked={s.picture} onChange={(e) => setState({ picture: e.target.checked })} /> picture
				</label>
				<button type="button" className="pw-btn" disabled={!live} onClick={() => setState({ asking: !s.asking })} title={`Ask about your selection (${mod}J)`}>
					Ask
				</button>
				<button type="button" className="pw-btn primary" disabled={!live} onClick={actions.done} title={`Hand the board to pi (${mod}Enter)`}>
					Done, take a look
				</button>
			</div>
			{s.asking && <AskBox onSend={actions.ask} />}
			{s.toast && <div className="pw-toast">{s.toast}</div>}
			{s.error && (
				<button type="button" className="pw-toast warn" onClick={() => setState({ error: "" })}>
					{s.error}
				</button>
			)}
			<Replies />
		</>
	);
}

function AskBox({ onSend }: { onSend: (q: string) => void }) {
	const [text, setText] = useState("");
	const ref = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		ref.current?.focus();
	}, []);
	const send = () => {
		if (!text.trim()) return;
		onSend(text.trim());
		setState({ asking: false });
	};
	return (
		<div className="pw-ask" onPointerDown={(e) => e.stopPropagation()}>
			<textarea
				ref={ref}
				value={text}
				placeholder="Ask pi about your selection (or the board)…"
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					e.stopPropagation(); // keep tldraw's shortcuts out of the text box
					if (e.key === "Enter" && !e.shiftKey) {
						e.preventDefault();
						send();
					} else if (e.key === "Escape") setState({ asking: false });
				}}
			/>
			<div className="pw-ask-row">
				<span>Enter to send · Shift+Enter for a new line · Esc to cancel</span>
				<button type="button" className="pw-btn primary" onClick={send} disabled={!text.trim()}>
					Send
				</button>
			</div>
		</div>
	);
}

function Replies() {
	const s = useDock();
	const end = useRef<HTMLDivElement>(null);
	// Block body: scrollIntoView returns a Promise in recent Chrome, and React would call a returned value as a cleanup.
	useEffect(() => {
		end.current?.scrollIntoView({ block: "end" });
	}, [s.replies.length, s.replyOpen]);
	if (!s.replies.length) return null;
	if (!s.replyOpen)
		return (
			<button type="button" className="pw-replies-tab" onPointerDown={(e) => e.stopPropagation()} onClick={() => setState({ replyOpen: true })}>
				pi · {s.replies.length}
			</button>
		);
	return (
		<div className="pw-replies" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
			<div className="pw-replies-head">
				<b>pi</b>
				<button type="button" onClick={() => setState({ replyOpen: false })} title="Hide">
					–
				</button>
			</div>
			<div className="pw-replies-body">
				{s.replies.map((r) => (
					<div key={r.id} className="pw-reply">
						<time>{new Date(r.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
						{r.text}
					</div>
				))}
				<div ref={end} />
			</div>
		</div>
	);
}
