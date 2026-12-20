import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Archive } from "./archive.ts";
import { viewerBuildId } from "./build-id.ts";
import { accessKey, loadConfig, type ViewerConfig } from "./config.ts";
import type { NotesScope, ViewerMeta, ViewSource } from "./contracts.ts";
import { compactFolderLabel, NotesArchive } from "./notes-archive.ts";
import { parseSource } from "./source.ts";

// FORK_MOD: unified Notes + Board viewer protocol v2 with read-only Notes APIs and loopback shutdown.
export const PROTOCOL = "pi-comms-viewer/2";
/** Content hash of the compiled server modules loaded by this daemon process. */
const BUILD_ID = viewerBuildId(dirname(fileURLToPath(import.meta.url)));
/** Shape of every view token minted by `/api/open`: 32 random bytes, hex-encoded. */
const VIEW_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
/** Allow active-branch note snapshots on loopback-authenticated `/api/open`. */
const MAX_OPEN_BODY_BYTES = 4 * 1024 * 1024;

const assets = new Map<string, readonly [string, string]>([
	["/", ["web/index.html", "text/html; charset=utf-8"]],
	["/app.js", ["web/app.js", "text/javascript; charset=utf-8"]],
	["/session.js", ["web/session.js", "text/javascript; charset=utf-8"]],
	["/markdown.js", ["web/markdown.js", "text/javascript; charset=utf-8"]],
	["/notes.js", ["web/notes.js", "text/javascript; charset=utf-8"]],
	[
		"/timespan-picker.js",
		["web/timespan-picker.js", "text/javascript; charset=utf-8"],
	],
	["/board.js", ["web/board.js", "text/javascript; charset=utf-8"]],
	["/style.css", ["web/style.css", "text/css; charset=utf-8"]],
	[
		"/vendor/marked.js",
		[import.meta.resolve("marked"), "text/javascript; charset=utf-8"],
	],
	[
		"/vendor/purify.js",
		[import.meta.resolve("dompurify"), "text/javascript; charset=utf-8"],
	],
] as const);

function authenticated(req: IncomingMessage, secret: string): boolean {
	const value = req.headers.authorization;
	if (!value?.startsWith("Bearer ")) return false;
	const provided = Buffer.from(value.slice(7));
	const expected = Buffer.from(secret);
	return (
		provided.length === expected.length && timingSafeEqual(provided, expected)
	);
}

async function body(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let length = 0;
	for await (const chunk of req) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		length += bytes.length;
		if (length > MAX_OPEN_BODY_BYTES)
			throw new Error("Viewer request is too large");
		chunks.push(bytes);
	}
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(
	res: ServerResponse,
	status: number,
	value: unknown,
	headers?: Record<string, string>,
): void {
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		...headers,
	});
	res.end(JSON.stringify(value));
}

function parseNotesScope(value: string | null): NotesScope {
	if (value === "folder" || value === "all") return value;
	return "current";
}

function parseOptionalInt(
	value: string | null,
	min: number,
	max: number,
): number | null {
	if (!value) return null;
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || Number.isNaN(parsed)) return null;
	return Math.max(min, Math.min(max, parsed));
}

function stableIdentity(source: ViewSource): string {
	return JSON.stringify({
		folder: source.folder,
		databasePath: source.databasePath,
		notesDatabasePath: source.notesDatabasePath ?? null,
		sessionId: source.sessionId,
		boardId: source.boardId,
	});
}

function buildViewUrl(
	publicUrl: string,
	token: string,
	source: ViewSource,
): string {
	const params = new URLSearchParams();
	if (token) params.set("view", token);
	if (source.initialTab) params.set("tab", source.initialTab);
	if (source.initialNoteSessionId)
		params.set("ns", source.initialNoteSessionId);
	if (source.initialNotePath) params.set("np", source.initialNotePath);
	return params.size ? `${publicUrl}/#${params.toString()}` : `${publicUrl}/`;
}

/** Start the unified read-only Notes + Board local HTTP viewer server. */
export async function startServer(config: ViewerConfig, key: string) {
	const views = new Map<string, { source: ViewSource; identity: string }>();
	const registered = new Map<string, string>();
	const archives = new Map<string, Archive>();
	const notesArchives = new Map<string, NotesArchive>();
	let lastSource: ViewSource | null = null;

	function getArchive(identity: string, source: ViewSource): Archive {
		let archive = archives.get(identity);
		if (!archive) {
			archive = new Archive(source);
			archives.set(identity, archive);
		}
		return archive;
	}

	function getNotesArchive(identity: string, source: ViewSource): NotesArchive {
		let notesArchive = notesArchives.get(identity);
		if (!notesArchive) {
			notesArchive = new NotesArchive(source);
			notesArchives.set(identity, notesArchive);
		}
		return notesArchive;
	}

	const server = createServer((req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader(
			"Content-Security-Policy",
			"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
		);
		void handle(req, res).catch((error: unknown) => {
			if (res.headersSent) {
				res.destroy();
				return;
			}
			json(res, 400, {
				error: error instanceof Error ? error.message : "Viewer request failed",
			});
		});
	});
	server.headersTimeout = 10_000;
	server.requestTimeout = 10_000;
	server.maxHeadersCount = 50;
	server.once("close", () => {
		for (const archive of archives.values()) {
			try {
				archive.close();
			} catch {
				// Best-effort close on shutdown.
			}
		}
		archives.clear();
		for (const notesArchive of notesArchives.values()) {
			try {
				notesArchive.close();
			} catch {
				// Best-effort close on shutdown.
			}
		}
		notesArchives.clear();
	});

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const url = new URL(req.url ?? "/", "http://localhost");
		if (req.method === "GET" && url.pathname === "/api/health") {
			json(res, 200, {
				protocol: PROTOCOL,
				buildId: BUILD_ID,
				host: config.host,
				publicUrl: config.publicUrl,
				requireKey: config.requireKey,
				pid: process.pid,
			});
			return;
		}
		if (req.method === "POST" && url.pathname === "/api/shutdown") {
			if (
				req.socket.remoteAddress !== "127.0.0.1" ||
				!authenticated(req, key)
			) {
				json(res, 403, {
					error: "Only the local Pi extension can shut down the viewer",
				});
				return;
			}
			// Hand back the last registered source (without stale branch snapshot when a sessionFile exists)
			// so an authorized local restart can immediately restore the active archive.
			const handoffSource = lastSource
				? lastSource.sessionFile
					? { ...lastSource, branchSnapshot: null }
					: lastSource
				: null;
			res.once("finish", () => {
				setImmediate(() => {
					server.close();
					server.closeAllConnections();
				});
			});
			json(
				res,
				200,
				{ ok: true, lastSource: handoffSource },
				{ Connection: "close" },
			);
			return;
		}
		if (req.method === "POST" && url.pathname === "/api/open") {
			// Only the local extension may register filesystem sources. View links cannot.
			if (
				req.socket.remoteAddress !== "127.0.0.1" ||
				!authenticated(req, key)
			) {
				json(res, 403, {
					error: "Only the local Pi extension can open a viewer archive",
				});
				return;
			}
			const source = parseSource(await body(req));
			const identity = stableIdentity(source);
			const archive = getArchive(identity, source);
			archive.updateSource({ sessionName: source.sessionName });
			archive.index();
			const notesArchive = getNotesArchive(identity, source);
			notesArchive.updateSource({
				sessionName: source.sessionName,
				sessionFile: source.sessionFile ?? null,
				branchSnapshot: source.branchSnapshot ?? null,
			});
			// FORK_MOD: keyless mode reserves the empty key for the latest registered view.
			let token = "";
			if (config.requireKey) {
				token = registered.get(identity) ?? randomBytes(32).toString("hex");
				registered.set(identity, token);
			}
			views.set(token, { source, identity });
			lastSource = source;
			json(res, 200, { url: buildViewUrl(config.publicUrl, token, source) });
			return;
		}
		if (req.method !== "GET") {
			json(res, 405, { error: "The viewer is read-only" });
			return;
		}
		if (url.pathname.startsWith("/api/")) {
			// Only the startup policy can select the keyless view.
			const token = config.requireKey
				? (req.headers.authorization?.replace(/^Bearer /, "") ?? "")
				: "";
			const view = views.get(token);
			if (!view) {
				if (!config.requireKey) {
					json(res, 404, {
						error:
							"Open an archive in Pi with /notes web or /board viewer first.",
					});
					return;
				}
				if (!token) {
					json(res, 401, {
						error:
							"This link has no viewing key. Open the viewer again with /notes web or /board viewer.",
					});
					return;
				}
				// FORK_MOD: a malformed token is a copy-paste error, a well-formed unknown one is stale or wrong.
				const error = VIEW_TOKEN_PATTERN.test(token)
					? "This viewer link has expired or is invalid. Run /notes web or /board viewer in Pi for a new link."
					: "This viewer key is invalid. Copy the full link from /notes web or /board viewer in Pi.";
				json(res, 401, { error });
				return;
			}
			const { source, identity } = view;
			const archive = getArchive(identity, source);
			const notesArchive = getNotesArchive(identity, source);

			// Scope ETags to the relevant backing store so Board and Notes cache cleanly.
			const isNotesRoute = url.pathname.startsWith("/api/notes/");
			const isMetaRoute = url.pathname === "/api/meta";
			const etag = isMetaRoute
				? `W/"m-${archive.versionToken()}--${notesArchive.versionToken()}"`
				: isNotesRoute
					? `W/"n-${notesArchive.versionToken()}"`
					: `W/"v-${archive.versionToken()}"`;
			if (req.headers["if-none-match"] === etag) {
				res.writeHead(304, { ETag: etag });
				res.end();
				return;
			}

			const board = url.searchParams.get("boardId") ?? source.boardId;
			let result: unknown;
			switch (url.pathname) {
				case "/api/meta": {
					const meta: ViewerMeta = {
						context: {
							sessionId: source.sessionId,
							sessionName: source.sessionName,
							boardId: source.boardId,
							folder: source.folder,
						},
						folderLabel: compactFolderLabel(source.folder) ?? source.folder,
						hasBoard: archive.hasData(),
						hasNotes: notesArchive.hasData(),
						sessionLabels: notesArchive.sessionLabelMap(
							archive.knownIdentityIds(),
						),
					};
					result = meta;
					break;
				}
				case "/api/boards":
					result = archive.index();
					break;
				case "/api/board":
					result = archive.detail(board);
					break;
				case "/api/threads":
					result = archive.threads(board, url.searchParams);
					break;
				case "/api/thread":
					result = archive.thread(
						board,
						url.searchParams.get("id") ?? "",
						url.searchParams,
					);
					break;
				case "/api/notes/sessions":
					result = notesArchive.sessions(
						parseNotesScope(url.searchParams.get("scope")),
					);
					break;
				case "/api/notes/list":
					result = notesArchive.list({
						scope: parseNotesScope(url.searchParams.get("scope")),
						sessionId: url.searchParams.get("sessionId"),
						folder: url.searchParams.get("folder"),
						query: url.searchParams.get("q"),
						contentQuery: url.searchParams.get("content"),
						pathQuery: url.searchParams.get("path"),
						projectQuery: url.searchParams.get("project"),
						from: url.searchParams.get("from"),
						to: url.searchParams.get("to"),
						includeDeleted: url.searchParams.get("includeDeleted") === "true",
						includeBody: url.searchParams.get("includeBody") === "true",
						limit: parseOptionalInt(url.searchParams.get("limit"), 1, 500),
						offset: parseOptionalInt(
							url.searchParams.get("offset"),
							0,
							100_000,
						),
					});
					break;
				case "/api/notes/activity":
					result = notesArchive.activity({
						scope: parseNotesScope(url.searchParams.get("scope")),
						sessionId: url.searchParams.get("sessionId"),
						folder: url.searchParams.get("folder"),
						query: url.searchParams.get("q"),
						contentQuery: url.searchParams.get("content"),
						pathQuery: url.searchParams.get("path"),
						projectQuery: url.searchParams.get("project"),
						includeDeleted: url.searchParams.get("includeDeleted") === "true",
					});
					break;
				case "/api/notes/read":
					result = notesArchive.read(
						url.searchParams.get("sessionId") ?? source.sessionId,
						url.searchParams.get("path") ?? "",
						url.searchParams.get("revisionId"),
					);
					break;
				case "/api/notes/diff":
					result = notesArchive.diff(
						url.searchParams.get("sessionId") ?? source.sessionId,
						url.searchParams.get("path") ?? "",
						url.searchParams.get("from"),
						url.searchParams.get("to"),
					);
					break;
				default:
					json(res, 404, { error: "Unknown viewer request" });
					return;
			}
			json(res, 200, result, { ETag: etag });
			return;
		}
		if (url.pathname === "/favicon.ico") {
			res.writeHead(204);
			res.end();
			return;
		}
		const asset = assets.get(url.pathname);
		if (!asset) {
			json(res, 404, { error: "Page not found" });
			return;
		}
		const content = await readFile(new URL(asset[0], import.meta.url));
		res.writeHead(200, { "Content-Type": asset[1] });
		res.end(content);
	}
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(config.port, config.host, () => {
			server.removeListener("error", reject);
			resolve();
		});
	});
	return server;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const config = await loadConfig();
	const server = await startServer(config, await accessKey());
	console.log(
		`Comms viewer (${PROTOCOL}) listening on ${config.host}:${config.port} (PID ${process.pid})`,
	);
	const stop = () => {
		server.close();
		server.closeAllConnections();
	};
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
}
