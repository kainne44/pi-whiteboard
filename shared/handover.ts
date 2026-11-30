// The message pi receives when the user hands the board over: Done, Ask, or an @pi note.
import { type BoardDiff, type Entry, describeDiff, entryLine, isEmptyDiff, shortId } from "./board.ts";

export type HandoverKind = "done" | "ask" | "mention";

export interface Handover {
	kind: HandoverKind;
	/** The user's comment (Done), question (Ask) or the note's text without "@pi" (mention). */
	text?: string;
	/** The @pi note's id. */
	noteId?: string;
	selected?: string[];
	/** Entries for the selection, for context. */
	selection?: Entry[];
	diff: BoardDiff;
	file?: string;
	hasImage: boolean;
}

export const MENTION = /^\s*@pi\b[\s:,]*/i;

export function handoverText(h: Handover): string {
	const where = h.file ? ` (${h.file})` : "";
	const lines: string[] = [];
	const comment = h.text?.trim();
	switch (h.kind) {
		case "done":
			lines.push(`[whiteboard${where}] I'm done, take a look at what I did on the board.`);
			if (comment) lines.push("", comment);
			break;
		case "ask":
			lines.push(`[whiteboard${where}] ${comment || "What do you think of this?"}`);
			break;
		case "mention":
			lines.push(`[whiteboard${where}] @pi note ${h.noteId}: ${JSON.stringify(comment ?? "")}`);
			break;
	}
	if (h.selection?.length) {
		lines.push("", h.kind === "ask" ? "About my selection:" : "My selection:", ...h.selection.map((e) => `  ${entryLine(e)}`));
	} else if (h.selected?.length) lines.push("", `My selection: ${h.selected.map(shortId).join(", ")}`);
	if (h.kind === "done" || !isEmptyDiff(h.diff)) {
		lines.push("", "Changes since you last looked:", describeDiff(h.diff));
	}
	if (h.hasImage) lines.push("", h.kind === "done" ? "A picture of the area I changed is attached." : "A picture of the area is attached.");
	return lines.join("\n");
}
