# pi-whiteboard: design

A shared tldraw whiteboard in the browser where you and pi brainstorm together. You draw, write sticky
notes and move things around; pi does the same through tools. pi acts only when you ask, and asking is
one click: **Done, take a look**.

## Principles

1. **Explicit turns.** Your edits never start a turn on their own. Three ways to hand the board over:
   - **Done** (button, or <kbd>⌘/Ctrl</kbd>+<kbd>Enter</kbd>): "I'm done, look at what I did." pi gets
     what changed since it last looked, your selection, an optional comment and a picture of the area
     that changed.
   - **Ask** (button, or <kbd>⌘/Ctrl</kbd>+<kbd>J</kbd>): a question about the current selection.
   - **`@pi` notes**: a sticky note (or text/shape) starting with `@pi` is sent when you finish typing it.
2. **pi always knows what changed.** The extension remembers the board as pi last saw it (after any
   whiteboard tool call or handover) and sends a diff: added, changed, moved and removed shapes, marked
   as yours.
3. **The conversation can stay on the board.** While pi works the board shows "pi is working…" and
   highlights the shapes it touches. When a turn that started from the board ends, pi's reply appears in
   a panel on the board, so you don't have to look at the terminal.
4. **Plain files.** The board autosaves to a `.tldr` file you can commit and open on tldraw.com or in the
   tldraw VS Code extension.
5. **Local only.** The server listens on 127.0.0.1 and every data endpoint needs a per-session token.

## Architecture

```text
 pi (Node)                                               browser tab
┌───────────────────────────────┐   SSE: cmd, status,   ┌────────────────────────────┐
│ extension/index.ts            │   reply, say          │ web/main.tsx  <Tldraw/>    │
│  tools  whiteboard_open/edit/ │──────────────────────▶│ web/apply.ts  ops → editor │
│         read/look             │                       │ web/dock.tsx  Done · Ask · │
│  /whiteboard command          │◀──────────────────────│               status, reply│
│  handover → sendUserMessage   │  POST /result /save   │ web/signals.ts @pi, diffs  │
│ extension/server.ts 127.0.0.1 │       /signal         └────────────────────────────┘
└──────────────┬────────────────┘
               ▼ atomic write
         whiteboard.tldr
shared/: ops.ts (op vocabulary), board.ts (describe, per-shape lines, diff), handover.ts (message text)
```

## Tools (model-facing)

| Tool | Purpose |
|---|---|
| `whiteboard_open` | Open (or create) a board file in the browser; returns the board as text. |
| `whiteboard_edit` | Apply ops as one undo step; optional `say` shows a short message on the board. Returns what changed plus the board. |
| `whiteboard_read` | The board as text, the user's selection and what changed since pi last looked. |
| `whiteboard_look` | A PNG of the board, some shapes, a region or the user's current view. |

### Ops: a brainstorming vocabulary

Every op upserts by `id` (a new id creates, an existing id updates only the given fields).

| op | does |
|---|---|
| `note` | sticky note |
| `box` | labelled shape (rectangle, ellipse, cloud, diamond, ...) |
| `text` | free text |
| `frame` | titled area; grows to fit its contents |
| `connect` | arrow bound to two shapes |
| `move` | reposition or reparent shapes, including the user's |
| `style` | recolor/restyle shapes |
| `delete` | remove shapes |
| `arrange` | grid, row, column, or flow (layered along arrows) |
| `cluster` | affinity mapping: make one frame per group, move the given shapes into it, arrange |

## Phases

1. **Two-way loop (this version):** board server, tools, Done/Ask/`@pi`, change diff, status, touched-shape
   highlight, reply panel, `say`.
2. **Brainstorm helpers:** templates (2×2, SWOT, fishbone, journey, event storming), dot voting, and
   in-board quick actions ("suggest 5 more", "group these") that call a model directly through the
   extension's model registry without a full agent turn.
3. **Artifacts on the board:** a custom shape hosting a sandboxed HTML/React prototype with a `window.pi`
   bridge (`complete`, `send`, `store`, `data`); export frames to draw.io.
