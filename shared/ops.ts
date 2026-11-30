// The board operations pi sends. Flat objects with an `op` discriminator: easy for a model to write.

export const OP_KINDS = ["note", "box", "text", "frame", "connect", "move", "style", "delete", "arrange", "cluster"] as const;
export type OpKind = (typeof OP_KINDS)[number];

export interface ClusterGroup {
	/** Frame title for the group. */
	label: string;
	/** Shapes to move into the group's frame. */
	ids: string[];
	/** Frame id; default derived from the label. */
	id?: string;
	color?: string;
}

export interface Op {
	op: OpKind;
	/** Stable id chosen by pi, or the id of a user's shape as shown by whiteboard_read. */
	id?: string;
	/** Box label or frame title. */
	label?: string;
	/** Note/text content. */
	text?: string;
	x?: number;
	y?: number;
	w?: number;
	h?: number;
	/** Frame id to put the shape in; "page" for top level. */
	parent?: string;
	geo?: string;
	color?: string;
	fill?: string;
	dash?: string;
	size?: string;
	font?: string;
	// connect
	from?: string;
	to?: string;
	bend?: number;
	// move
	dx?: number;
	dy?: number;
	// move / style / delete / arrange
	ids?: string[];
	// arrange
	frame?: string;
	as?: "grid" | "row" | "column" | "flow";
	direction?: "right" | "down";
	gap?: number;
	columns?: number;
	// cluster
	groups?: ClusterGroup[];
}

export interface OpsResult {
	lines: string[];
	warnings: string[];
	/** Shapes created or changed, for highlighting. */
	touched: string[];
}

export interface LookRequest {
	ids?: string[];
	region?: { x: number; y: number; w: number; h: number };
	/** Capture what the user is currently looking at. */
	viewport?: boolean;
	maxSize: number;
}

export interface LookResult {
	/** base64 PNG */
	data: string;
	width: number;
	height: number;
	bounds: { x: number; y: number; w: number; h: number };
	shapes: number;
}

export const GEOS = ["rectangle", "ellipse", "diamond", "hexagon", "oval", "cloud", "triangle", "star", "rhombus", "trapezoid", "arrow-right", "arrow-left", "arrow-up", "arrow-down", "x-box", "check-box", "heart"] as const;
export const COLORS = ["black", "grey", "light-violet", "violet", "blue", "light-blue", "yellow", "orange", "green", "light-green", "light-red", "red", "white"] as const;
export const FILLS = ["none", "semi", "solid", "pattern"] as const;
export const DASHES = ["draw", "solid", "dashed", "dotted"] as const;
export const SIZES = ["s", "m", "l", "xl"] as const;
export const FONTS = ["draw", "sans", "serif", "mono"] as const;
export const ARRANGEMENTS = ["grid", "row", "column", "flow"] as const;
