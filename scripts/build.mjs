// Bundles the whiteboard page (React + tldraw) into web/dist. Run with `npm run build`.
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "web", "dist");
mkdirSync(out, { recursive: true });

await build({
	entryPoints: [join(root, "web", "main.tsx")],
	outfile: join(out, "app.js"),
	bundle: true,
	format: "esm",
	jsx: "automatic",
	minify: process.env.DEBUG ? false : true,
	sourcemap: false,
	target: "es2022",
	define: { "process.env.NODE_ENV": '"production"' },
	loader: { ".woff": "file", ".woff2": "file", ".svg": "file", ".png": "file" },
	logLevel: "info",
});

writeFileSync(
	join(out, "index.html"),
	`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>pi whiteboard</title>
<link rel="stylesheet" href="/app.css" />
</head>
<body>
<div id="root"></div>
<script type="module" src="/app.js"></script>
</body>
</html>
`,
);
