# pi-whiteboard

A shared [tldraw](https://tldraw.dev) whiteboard for brainstorming with [pi](https://github.com/earendil-works/pi).
You sketch, write sticky notes and move things around; pi does the same through tools. pi only acts when you
hand the board over, and that's one click: **Done, take a look**.

![The whiteboard with pi's dock, two theme frames and a reply](docs/screenshot.png)

## Install

```sh
pi install git:github.com/kainne44/pi-whiteboard
```

Then `/reload` in a running pi session. The built page ships in `web/dist`, so there's no build step. Needs
Node 22.18+ and a browser.

## Use

Ask pi to brainstorm with you ("let's brainstorm onboarding ideas on a whiteboard"), or open a board yourself
with `/whiteboard [file.tldr]` (default `whiteboard.tldr` in the working directory). The board autosaves to that
file, which you can commit and open on tldraw.com or in tldraw's VS Code extension.

### Handing the board to pi

| How | What pi gets |
|---|---|
| **Done, take a look** (or <kbd>⌘/Ctrl</kbd>+<kbd>Enter</kbd>) | Everything you added, changed, moved or removed since pi last looked, your selection, and a picture of the area you changed |
| **Ask** (or <kbd>⌘/Ctrl</kbd>+<kbd>J</kbd>) | Your question, the shapes you selected, and a picture of them |
| A note starting with **`@pi`** | The note's request, sent when you finish typing it (once per text). pi does it or puts a reply note next to it |

Untick **picture** in the dock to hand over text only.

While pi works, the dock shows *pi is working…* and the shapes pi touches are outlined for a moment (and
scrolled into view if they're off screen). When a turn that involved the board ends, pi's reply appears in the
panel at the bottom right, so you can stay in the browser.

### pi's tools

| Tool | What it does |
|---|---|
| `whiteboard_open` | Opens a board in the browser and returns it as text |
| `whiteboard_edit` | Applies ops as one undo step, with an optional one-line `say` shown on the board |
| `whiteboard_read` | The board as text: shapes with ids, text, positions and styles, the user's shapes marked `(user)`, the selection, the user's view and what changed since pi last looked |
| `whiteboard_look` | A PNG of the board, some shapes, a region or the user's current view |

`whiteboard_edit` ops (each upserts by `id`):

| op | Does |
|---|---|
| `note`, `box`, `text`, `frame` | Sticky note, labelled shape, free text, titled area (grows to fit its contents) |
| `connect` | Arrow bound to two shapes |
| `move`, `style`, `delete` | Reposition or reparent, restyle, or remove shapes, including the user's |
| `arrange` | Lay shapes out as a grid, row, column, or flow along their arrows |
| `cluster` | Affinity mapping: one frame per theme, the shapes moved into it, the frames in a row |

New shapes without a position go below the existing content, and replies to an `@pi` note (id `<note>-reply`) go
next to it.

## How it works

```text
 pi (Node)                                               browser tab
┌───────────────────────────────┐   SSE: cmd, status,   ┌────────────────────────────┐
│ extension/index.ts            │   reply               │ web/main.tsx  <Tldraw/>    │
│  tools, /whiteboard,          │──────────────────────▶│ web/apply.ts  ops → editor │
│  handover → sendUserMessage   │◀──────────────────────│ web/dock.tsx  Done · Ask · │
│ extension/server.ts 127.0.0.1 │  POST /result /save   │               status, reply│
└──────────────┬────────────────┘       /signal         └────────────────────────────┘
               ▼ atomic write
         whiteboard.tldr
```

- The server listens on 127.0.0.1 only, refuses other `Host` headers, and needs a per-session token on every
  data endpoint. The newest tab owns the board; an older one stops saving.
- The extension remembers the board as pi last saw it (after any whiteboard tool or handover), so a handover
  carries a diff (`shared/board.ts`) rather than the whole board.
- `shared/handover.ts` writes the message pi receives; `web/apply.ts` applies ops with the real tldraw `Editor`,
  so arrows stay bound and frames behave as if drawn by hand.

See [DESIGN.md](DESIGN.md) for the roadmap: brainstorm templates and in-board quick actions next, then live
HTML/React prototypes as shapes on the board.

## Develop

```sh
npm install
npm run build       # rebuild web/dist after changing web/ or shared/ (DEBUG=1 for an unminified bundle)
npm run typecheck
npm test            # unit tests, plus end to end in headless Chrome (set CHROME=... if it's not in /Applications)
```

Extension changes need `/reload` in pi; page changes need `npm run build` and a reload of the tab. Commit
`web/dist` after building, because pi installs from git without dev dependencies.

The tldraw SDK runs in development mode on `http://127.0.0.1` (with a small "license" link in the corner), which
tldraw allows without a license key for local use.

## License

MIT
