import {
	type ExtensionContext,
	getMarkdownTheme,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	decodePrintableKey,
	Key,
	Markdown,
	matchesKey,
	type TUI,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type {
	NoteDetail,
	NoteDiffResponse,
	NoteListItem,
	NotesScope,
} from "../board/viewer/contracts.js";
import type { NotesViewerDataSource } from "./viewer-data.js";

/** Result returned when the TUI `/notes` viewer closes or hands off to another screen. */
export type NotesViewerOutcome =
	| undefined
	| { kind: "web"; sessionId?: string; path?: string }
	| { kind: "settings"; tab: "notes" | "board" };

const WIDE_BREAKPOINT = 100;

interface ListRow {
	kind: "group" | "note";
	label: string;
	noteIndex?: number;
	note?: NoteListItem;
}

function formatCompactTime(iso: string): string {
	const parsed = new Date(iso);
	if (Number.isNaN(parsed.getTime())) return iso.slice(0, 16);
	return new Intl.DateTimeFormat("en-US", {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(parsed);
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
	return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

/** Pad or truncate an ANSI string to an exact visible column width. */
function fitWidth(text: string, width: number): string {
	if (width <= 0) return "";
	const clipped = truncateToWidth(text, width, "…");
	const pad = width - visibleWidth(clipped);
	return pad > 0 ? `${clipped}${" ".repeat(pad)}` : clipped;
}

/** Align left and right segments cleanly inside `width` columns without overflow. */
function splitLine(left: string, right: string, width: number): string {
	if (width <= 0) return "";
	const rightW = visibleWidth(right);
	if (rightW >= width) return truncateToWidth(right, width, "");
	const leftMax = Math.max(0, width - rightW - (rightW > 0 ? 1 : 0));
	const clippedLeft = truncateToWidth(left, leftMax, "…");
	const gap = Math.max(0, width - visibleWidth(clippedLeft) - rightW);
	return `${clippedLeft}${" ".repeat(gap)}${right}`;
}

function printableChar(data: string): string | null {
	const decoded = decodePrintableKey(data);
	if (decoded && decoded.length > 0) return decoded;
	if (
		data.length > 0 &&
		!data.startsWith("\x1b") &&
		data.charCodeAt(0) >= 32 &&
		data.charCodeAt(0) !== 127
	) {
		return data;
	}
	return null;
}

/**
 * Create the interactive Pi TUI Notes viewer component.
 * Exported separately from `openNotesViewer` so layout and widths can be probed directly.
 */
function createNotesViewerComponent(
	tui: Pick<TUI, "requestRender" | "terminal">,
	theme: Pick<Theme, "fg" | "bold">,
	done: (outcome: NotesViewerOutcome) => void,
	data: NotesViewerDataSource,
	options: { boardTab?: boolean } = {},
): Component & { handleInput(data: string): void } {
	let scope: NotesScope = "current";
	let query = "";
	let filterMode = false;
	let focusPane: "list" | "reader" = "list";
	let narrowMode: "list" | "reader" = "list";
	let rawMode = false;
	let diffMode = false;
	let revPickerOpen = false;
	let revCursor = 0;
	let selectedIndex = 0;
	let selectedRevisionId = "";
	let listScroll = 0;
	let readerScroll = 0;
	let readerPageHeight = 10;
	let lastRenderWidth = tui.terminal.columns || 120;

	// Reuse a single Markdown component across frames to preserve its internal render cache.
	const markdown = new Markdown("", 0, 0, getMarkdownTheme());
	let lastMarkdownText: string | undefined;
	let cachedDetail: NoteDetail | null = null;
	let cachedDiff: NoteDiffResponse | null = null;
	let listData = data.list(scope, query);

	function reloadList(preserveSelection = false): void {
		const prev = preserveSelection ? listData.notes[selectedIndex] : undefined;
		listData = data.list(scope, query);
		if (prev) {
			const idx = listData.notes.findIndex(
				(item) => item.sessionId === prev.sessionId && item.path === prev.path,
			);
			selectedIndex = idx >= 0 ? idx : 0;
		} else {
			selectedIndex = Math.max(
				0,
				Math.min(selectedIndex, Math.max(0, listData.notes.length - 1)),
			);
		}
		selectedRevisionId = "";
		readerScroll = 0;
		revPickerOpen = false;
		loadCurrentDetail();
	}

	function loadCurrentDetail(): void {
		const item = listData.notes[selectedIndex];
		if (!item) {
			cachedDetail = null;
			cachedDiff = null;
			return;
		}
		if (item.sessionId.startsWith("server:")) {
			data.fetchServerNote(item.sessionId, item.path, () => {
				loadCurrentDetail();
				tui.requestRender();
			});
		}
		try {
			cachedDetail = data.read(
				item.sessionId,
				item.path,
				selectedRevisionId || undefined,
			);
			cachedDiff = diffMode
				? data.diff(item.sessionId, item.path, cachedDetail.revisionId)
				: null;
		} catch {
			cachedDetail = null;
			cachedDiff = null;
		}
	}

	loadCurrentDetail();

	function buildListRows(): { rows: ListRow[]; selectedRowIdx: number } {
		const rows: ListRow[] = [];
		let selectedRowIdx = 0;
		let lastSessionId = "";
		for (let i = 0; i < listData.notes.length; i++) {
			const note = listData.notes[i]!;
			if (scope !== "current" && note.sessionId !== lastSessionId) {
				lastSessionId = note.sessionId;
				const groupSuffix =
					scope === "all" &&
					note.folderLabel &&
					!note.sessionLabel.includes(note.folderLabel)
						? ` (${note.folderLabel})`
						: "";
				rows.push({
					kind: "group",
					label: `${note.sessionLabel}${groupSuffix}`,
				});
			}
			if (i === selectedIndex) selectedRowIdx = rows.length;
			rows.push({ kind: "note", label: note.path, noteIndex: i, note });
		}
		return { rows, selectedRowIdx };
	}

	function renderDiffLines(width: number): string[] {
		if (!cachedDiff) return [theme.fg("dim", "No diff available.")];
		const header = cachedDiff.fromVersion
			? `Diff v${cachedDiff.fromVersion} → v${cachedDiff.toVersion}  +${cachedDiff.additions} -${cachedDiff.deletions}`
			: `Initial revision v${cachedDiff.toVersion}  +${cachedDiff.additions} lines`;
		const lines: string[] = [theme.bold(header), ""];
		if (!cachedDiff.hunks.length) {
			lines.push(theme.fg("dim", "No differences between revisions."));
			return lines;
		}
		for (const hunk of cachedDiff.hunks) {
			lines.push(
				theme.fg(
					"accent",
					`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
				),
			);
			for (const line of hunk.lines) {
				const prefix =
					line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  ";
				const wrapped = wrapTextWithAnsi(
					`${prefix}${line.text}`,
					Math.max(10, width),
				);
				for (const seg of wrapped) {
					if (line.kind === "add") lines.push(theme.fg("success", seg));
					else if (line.kind === "del") lines.push(theme.fg("error", seg));
					else lines.push(theme.fg("dim", seg));
				}
			}
			lines.push("");
		}
		return lines;
	}

	function renderReaderBodyLines(width: number): string[] {
		if (!cachedDetail) {
			const counts = listData.counts;
			if (query) {
				return [
					theme.bold(`No notes match "${query}".`),
					"",
					theme.fg("dim", "Press Esc to clear the filter or / to edit it."),
				];
			}
			const hintParts: string[] = [];
			if (scope === "current" && counts.folder > 0) {
				hintParts.push(`Press 2 for this folder (${counts.folder} notes)`);
			}
			if (scope !== "all" && counts.all > 0) {
				hintParts.push(`Press 3 for all sessions (${counts.all} notes)`);
			}
			hintParts.push("Press s for settings");
			return [
				theme.bold(
					scope === "current"
						? "No notes saved in this session yet."
						: "No notes found in this scope.",
				),
				"",
				...wrapTextWithAnsi(
					`${hintParts.join(" · ")}.`,
					Math.max(10, width),
				).map((line) => theme.fg("dim", line)),
			];
		}

		if (revPickerOpen) {
			const lines = [
				theme.bold(`Revisions for ${cachedDetail.path}`),
				theme.fg("dim", "↑/↓ select · Enter open · d diff · Esc back"),
				"",
			];
			cachedDetail.revisions.forEach((rev, idx) => {
				const marker = idx === revCursor ? theme.fg("accent", "▸ ") : "  ";
				const activeTag = rev.isCurrent ? theme.fg("accent", " [current]") : "";
				const delTag =
					rev.mode === "delete" ? theme.fg("error", " [deleted]") : "";
				const row = `${marker}v${rev.version}  ${formatCompactTime(rev.updatedAt)}  ${formatBytes(rev.bytes)}${activeTag}${delTag}`;
				lines.push(idx === revCursor ? theme.bold(row) : row);
			});
			return lines;
		}

		if (diffMode) return renderDiffLines(width);

		if (rawMode) {
			const rawLines: string[] = [];
			for (const rawLine of cachedDetail.text.split(/\r?\n/)) {
				if (!rawLine.length) {
					rawLines.push("");
					continue;
				}
				rawLines.push(...wrapTextWithAnsi(rawLine, Math.max(10, width)));
			}
			return rawLines.length ? rawLines : [theme.fg("dim", "(empty note)")];
		}

		const mdText = cachedDetail.text || "_(empty note)_";
		if (mdText !== lastMarkdownText) {
			markdown.setText(mdText);
			lastMarkdownText = mdText;
		}
		return [...markdown.render(Math.max(10, width))];
	}

	function renderScopeTabs(): string {
		const counts = listData.counts;
		const tab = (key: string, label: string, id: NotesScope, count: number) => {
			const text = `[${key}] ${label} (${count})`;
			return scope === id
				? theme.bold(theme.fg("accent", text))
				: theme.fg("dim", text);
		};
		return [
			tab("1", "Current", "current", counts.current),
			tab("2", "Folder", "folder", counts.folder),
			tab("3", "All", "all", counts.all),
		].join("  ");
	}

	function renderListPane(width: number, height: number): string[] {
		const isFocused = focusPane === "list";
		const title = isFocused
			? theme.bold(theme.fg("accent", `Notes (${listData.notes.length})`))
			: theme.bold(`Notes (${listData.notes.length})`);
		const out: string[] = [fitWidth(title, width)];
		const bodyRows = Math.max(1, height - 1);

		if (!listData.notes.length) {
			out.push(
				fitWidth(
					theme.fg(
						"dim",
						query ? "No matching notes." : "No notes in this scope.",
					),
					width,
				),
			);
			while (out.length < height) out.push(" ".repeat(width));
			return out;
		}

		const { rows, selectedRowIdx } = buildListRows();
		if (selectedRowIdx < listScroll) listScroll = selectedRowIdx;
		if (selectedRowIdx >= listScroll + bodyRows) {
			listScroll = Math.max(0, selectedRowIdx - bodyRows + 1);
		}
		listScroll = Math.max(
			0,
			Math.min(listScroll, Math.max(0, rows.length - bodyRows)),
		);

		const slice = rows.slice(listScroll, listScroll + bodyRows);
		for (const row of slice) {
			if (row.kind === "group") {
				out.push(fitWidth(theme.fg("dim", `── ${row.label}`), width));
				continue;
			}
			const note = row.note!;
			const isSelected = row.noteIndex === selectedIndex;
			const pointer = isSelected ? theme.fg("accent", "▸ ") : "  ";
			const badge =
				note.revisionCount > 1
					? theme.fg("dim", `v${note.revisionCount}`)
					: theme.fg("dim", formatBytes(note.bytes));
			const label = isSelected ? theme.bold(note.path) : note.path;
			out.push(fitWidth(splitLine(`${pointer}${label}`, badge, width), width));
		}
		while (out.length < height) out.push(" ".repeat(width));
		return out;
	}

	function renderReaderPane(
		width: number,
		height: number,
		isNarrow: boolean,
	): string[] {
		const isFocused = isNarrow || focusPane === "reader";
		const bodyLines = renderReaderBodyLines(width);
		const headerHeight = cachedDetail ? 2 : 1;
		const contentHeight = Math.max(1, height - headerHeight);
		readerPageHeight = contentHeight;

		const maxScroll = Math.max(0, bodyLines.length - contentHeight);
		// Keep the highlighted revision row visible when navigating the revision picker.
		if (revPickerOpen) {
			const cursorLine = 3 + revCursor;
			if (cursorLine < readerScroll) readerScroll = cursorLine;
			else if (cursorLine >= readerScroll + contentHeight) {
				readerScroll = cursorLine - contentHeight + 1;
			}
		}
		readerScroll = Math.max(0, Math.min(readerScroll, maxScroll));

		const out: string[] = [];
		if (cachedDetail) {
			const modeTag = revPickerOpen
				? "REVS"
				: diffMode
					? "DIFF"
					: rawMode
						? "RAW"
						: "";
			const revTag = `v${cachedDetail.version}/${cachedDetail.revisions.length}`;
			const endLine = Math.min(bodyLines.length, readerScroll + contentHeight);
			const posTag =
				bodyLines.length > contentHeight
					? `L${readerScroll + 1}-${endLine}/${bodyLines.length}`
					: "";
			const rightMeta = [modeTag, revTag, posTag].filter(Boolean).join(" · ");
			const titlePrefix = isNarrow ? theme.fg("dim", "← ") : "";
			const titleText = isFocused
				? theme.bold(theme.fg("accent", cachedDetail.path))
				: theme.bold(cachedDetail.path);
			out.push(
				fitWidth(
					splitLine(
						`${titlePrefix}${titleText}`,
						theme.fg("dim", rightMeta),
						width,
					),
					width,
				),
			);
			const timeText = formatCompactTime(cachedDetail.updatedAt);
			const metaParts = [
				cachedDetail.sessionLabel,
				...(cachedDetail.sessionLabel.includes(timeText) ? [] : [timeText]),
				formatBytes(cachedDetail.bytes),
			];
			const metaLine = metaParts.join(" · ");
			out.push(fitWidth(theme.fg("dim", metaLine), width));
		} else {
			out.push(fitWidth(theme.fg("dim", "Reader"), width));
		}

		const visible = bodyLines.slice(readerScroll, readerScroll + contentHeight);
		for (const line of visible) out.push(fitWidth(line, width));
		while (out.length < height) out.push(" ".repeat(width));
		return out;
	}

	return {
		render(width: number): string[] {
			if (width <= 0) return [];
			lastRenderWidth = width;
			const safeWidth = Math.max(20, width);
			const rows = Math.max(14, tui.terminal.rows || 24);
			const isWide = safeWidth >= WIDE_BREAKPOINT;
			const rule = theme.fg("accent", "─".repeat(safeWidth));
			const divider = theme.fg("dim", "─".repeat(safeWidth));

			const topLeft = `${theme.bold("Notes")}  ${renderScopeTabs()}`;
			const topRight = isWide ? theme.fg("dim", "[w] Web  [s] Settings") : "";
			const topBar = splitLine(topLeft, topRight, safeWidth);

			const server = data.serverStatus();
			const statusLines: string[] = [];
			if (filterMode || query) {
				const prompt = filterMode
					? `${theme.fg("accent", "/ ")}${query}${theme.fg("accent", "█")}  ${theme.fg("dim", "(Enter keep · Esc clear)")}`
					: `${theme.fg("dim", "Filter: ")}${theme.bold(query)}  ${theme.fg("dim", "(/ edit · Esc clear)")}`;
				statusLines.push(truncateToWidth(prompt, safeWidth, "…"));
			}
			if (data.storage === "server" && (server.loading || server.error)) {
				const msg = server.loading
					? theme.fg("dim", "Loading server notes archive…")
					: theme.fg("error", `Server notes unavailable: ${server.error}`);
				statusLines.push(truncateToWidth(msg, safeWidth, "…"));
			}

			const footerText = isWide
				? `↑/↓ move · Tab pane · / filter · r rev · d diff · m raw · w web · s settings${options.boardTab !== false ? " · b board" : ""} · Esc close`
				: narrowMode === "list"
					? "Enter open · 1/2/3 scope · / filter · w web · s settings · Esc close"
					: "↑/↓ scroll · PgUp/PgDn · r rev · d diff · m raw · w web · ←/Esc list";
			const footer = theme.fg(
				"dim",
				truncateToWidth(footerText, safeWidth, "…"),
			);

			// Top rule + topBar + statusLines + divider + body + divider + footer + bottom rule
			const chromeRows = 6 + statusLines.length;
			const bodyHeight = Math.max(5, rows - chromeRows);

			const body: string[] = [];
			if (isWide) {
				const leftWidth = Math.max(
					28,
					Math.min(44, Math.floor(safeWidth * 0.34)),
				);
				const rightWidth = Math.max(20, safeWidth - leftWidth - 3);
				const leftLines = renderListPane(leftWidth, bodyHeight);
				const rightLines = renderReaderPane(rightWidth, bodyHeight, false);
				const sep = theme.fg("dim", " │ ");
				for (let i = 0; i < bodyHeight; i++) {
					body.push(`${leftLines[i]!}${sep}${rightLines[i]!}`);
				}
			} else if (narrowMode === "list") {
				body.push(...renderListPane(safeWidth, bodyHeight));
			} else {
				body.push(...renderReaderPane(safeWidth, bodyHeight, true));
			}

			return [
				rule,
				topBar,
				...statusLines,
				divider,
				...body,
				divider,
				footer,
				rule,
			].map((line) => truncateToWidth(line, width, ""));
		},

		invalidate(): void {
			markdown.invalidate();
		},

		handleInput(input: string): void {
			const isWide = lastRenderWidth >= WIDE_BREAKPOINT;

			// 1. Inline filter input mode
			if (filterMode) {
				if (matchesKey(input, Key.escape)) {
					query = "";
					filterMode = false;
					reloadList(false);
				} else if (
					matchesKey(input, Key.enter) ||
					matchesKey(input, Key.return)
				) {
					filterMode = false;
				} else if (matchesKey(input, Key.backspace)) {
					query = query.slice(0, -1);
					reloadList(false);
				} else {
					const ch = printableChar(input);
					if (ch) {
						query += ch;
						reloadList(false);
					}
				}
				tui.requestRender();
				return;
			}

			// 2. Revision picker overlay
			if (revPickerOpen && cachedDetail) {
				const revs = cachedDetail.revisions;
				if (matchesKey(input, Key.escape) || input === "r") {
					revPickerOpen = false;
				} else if (matchesKey(input, Key.up) || input === "k") {
					revCursor = Math.max(0, revCursor - 1);
				} else if (matchesKey(input, Key.down) || input === "j") {
					revCursor = Math.min(revs.length - 1, revCursor + 1);
				} else if (
					matchesKey(input, Key.enter) ||
					matchesKey(input, Key.return) ||
					input === "d"
				) {
					const chosen = revs[revCursor];
					if (chosen) {
						selectedRevisionId = chosen.isCurrent ? "" : chosen.id;
						if (input === "d") {
							diffMode = true;
							rawMode = false;
						}
						revPickerOpen = false;
						readerScroll = 0;
						loadCurrentDetail();
					}
				}
				tui.requestRender();
				return;
			}

			// 3. Global scope & mode shortcuts
			if (input === "1" || input === "2" || input === "3") {
				const nextScope: NotesScope =
					input === "1" ? "current" : input === "2" ? "folder" : "all";
				if (nextScope !== scope) {
					scope = nextScope;
					if (scope === "all" && data.storage === "server") {
						data.ensureServerArchive(() => {
							reloadList(true);
							tui.requestRender();
						});
					}
					narrowMode = "list";
					reloadList(false);
					tui.requestRender();
				}
				return;
			}

			if (input === "/") {
				filterMode = true;
				tui.requestRender();
				return;
			}

			if (input === "w") {
				const active = listData.notes[selectedIndex];
				if (!active) {
					done({ kind: "web" });
					return;
				}
				const sessionId = active.sessionId.startsWith("server:")
					? active.sessionId.slice("server:".length).replace(/^\/+/, "")
					: active.sessionId;
				done({ kind: "web", sessionId, path: active.path });
				return;
			}

			if (input === "s") {
				done({ kind: "settings", tab: "notes" });
				return;
			}

			if (input === "b" && options.boardTab !== false) {
				done({ kind: "settings", tab: "board" });
				return;
			}

			if (input === "r" && cachedDetail) {
				revPickerOpen = true;
				const currentIdx = cachedDetail.revisions.findIndex(
					(rev) => rev.id === cachedDetail!.revisionId,
				);
				revCursor = currentIdx >= 0 ? currentIdx : 0;
				readerScroll = 0;
				if (!isWide) narrowMode = "reader";
				focusPane = "reader";
				tui.requestRender();
				return;
			}

			if (input === "d" && cachedDetail) {
				diffMode = !diffMode;
				if (diffMode) rawMode = false;
				readerScroll = 0;
				if (!isWide) narrowMode = "reader";
				loadCurrentDetail();
				tui.requestRender();
				return;
			}

			if (input === "m" && cachedDetail) {
				rawMode = !rawMode;
				if (rawMode) diffMode = false;
				readerScroll = 0;
				if (!isWide) narrowMode = "reader";
				tui.requestRender();
				return;
			}

			// 4. Escape / quit / back navigation
			if (matchesKey(input, Key.escape) || input === "q") {
				if (!isWide && narrowMode === "reader") {
					narrowMode = "list";
					tui.requestRender();
					return;
				}
				if (matchesKey(input, Key.escape) && query) {
					query = "";
					reloadList(false);
					tui.requestRender();
					return;
				}
				done(undefined);
				return;
			}

			// 5. Focus & pane switching
			if (matchesKey(input, Key.tab) || matchesKey(input, Key.shift(Key.tab))) {
				if (isWide) {
					focusPane = focusPane === "list" ? "reader" : "list";
				} else {
					narrowMode = narrowMode === "list" ? "reader" : "list";
				}
				tui.requestRender();
				return;
			}

			if (matchesKey(input, Key.left) || matchesKey(input, Key.backspace)) {
				if (isWide) focusPane = "list";
				else narrowMode = "list";
				tui.requestRender();
				return;
			}

			if (
				matchesKey(input, Key.right) ||
				matchesKey(input, Key.enter) ||
				matchesKey(input, Key.return)
			) {
				if (listData.notes.length > 0) {
					if (isWide) focusPane = "reader";
					else narrowMode = "reader";
					tui.requestRender();
				}
				return;
			}

			// 6. Reader page scrolling (available from either pane)
			if (matchesKey(input, Key.pageUp) || matchesKey(input, Key.ctrl("u"))) {
				readerScroll = Math.max(
					0,
					readerScroll - Math.max(3, readerPageHeight - 2),
				);
				tui.requestRender();
				return;
			}
			if (matchesKey(input, Key.pageDown) || matchesKey(input, Key.ctrl("d"))) {
				readerScroll += Math.max(3, readerPageHeight - 2);
				tui.requestRender();
				return;
			}
			if (input === "g" || matchesKey(input, Key.home)) {
				readerScroll = 0;
				tui.requestRender();
				return;
			}
			if (input === "G" || matchesKey(input, Key.end)) {
				readerScroll = Number.MAX_SAFE_INTEGER;
				tui.requestRender();
				return;
			}

			// 7. Directional movement (list selection or reader scroll)
			const inReader = isWide
				? focusPane === "reader"
				: narrowMode === "reader";
			if (matchesKey(input, Key.up) || input === "k") {
				if (inReader) {
					readerScroll = Math.max(0, readerScroll - 1);
				} else if (listData.notes.length > 0 && selectedIndex > 0) {
					selectedIndex--;
					selectedRevisionId = "";
					readerScroll = 0;
					loadCurrentDetail();
				}
				tui.requestRender();
				return;
			}
			if (matchesKey(input, Key.down) || input === "j") {
				if (inReader) {
					readerScroll += 1;
				} else if (selectedIndex < listData.notes.length - 1) {
					selectedIndex++;
					selectedRevisionId = "";
					readerScroll = 0;
					loadCurrentDetail();
				}
				tui.requestRender();
			}
		},
	};
}

/** Open the interactive Pi TUI Notes viewer overlay. */
export async function openNotesViewer(
	ctx: ExtensionContext,
	data: NotesViewerDataSource,
	options: { boardTab?: boolean } = {},
): Promise<NotesViewerOutcome> {
	return ctx.ui.custom<NotesViewerOutcome>((tui, theme, _kb, done) =>
		createNotesViewerComponent(tui, theme, done, data, options),
	);
}
