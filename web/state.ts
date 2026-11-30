// A tiny store for the dock: connection, pi's status, replies and toasts.
import { useSyncExternalStore } from "react";

export interface Reply {
	id: number;
	text: string;
	at: number;
}

export interface DockState {
	connection: "connecting" | "live" | "lost" | "superseded";
	busy: boolean;
	queued: boolean;
	file: string;
	picture: boolean;
	asking: boolean;
	replies: Reply[];
	replyOpen: boolean;
	toast: string;
	error: string;
}

let state: DockState = {
	connection: "connecting",
	busy: false,
	queued: false,
	file: "",
	picture: true,
	asking: false,
	replies: [],
	replyOpen: true,
	toast: "",
	error: "",
};
const listeners = new Set<() => void>();
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;

export const getState = () => state;

export function setState(patch: Partial<DockState>) {
	state = { ...state, ...patch };
	for (const l of listeners) l();
}

export function useDock(): DockState {
	return useSyncExternalStore(
		(l) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		() => state,
	);
}

export function toast(text: string, ms = 3500) {
	clearTimeout(toastTimer);
	setState({ toast: text });
	toastTimer = setTimeout(() => setState({ toast: "" }), ms);
}

export function addReply(text: string) {
	setState({ replies: [...state.replies.slice(-19), { id: nextId++, text, at: Date.now() }], replyOpen: true });
}
