import { createBoardController } from "./board.js";
import { createNotesController } from "./notes.js";
import {
	$,
	api,
	appState,
	busy,
	initialHash,
	initTheme,
	run,
	syncHash,
	syncRefreshButton,
	toggleTheme,
	token,
} from "./session.js";

const notes = createNotesController();
const board = createBoardController();

let notesInitialized = false;

function isTypingTarget(target) {
	if (!target || !(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function setHelpOpen(open) {
	$("help-modal").hidden = !open;
}

async function switchTab(tab) {
	appState.tab = tab;
	const showNotes = tab === "notes";
	$("notes-view").hidden = !showNotes;
	$("board-view").hidden = showNotes;
	$("tab-notes").setAttribute("aria-selected", String(showNotes));
	$("tab-board").setAttribute("aria-selected", String(!showNotes));
	document.title = showNotes ? "Notes · Agent Comms" : "Board · Agent Comms";
	syncRefreshButton();
	syncHash();

	if (showNotes && !notesInitialized) {
		notesInitialized = true;
		await notes.init(Boolean(initialHash.get("np")));
	} else if (!showNotes && !appState.board.initialized) {
		await board.init();
	}
}

function toggleSidebar() {
	const collapsed = document.body.classList.toggle("sidebar-collapsed");
	$("toggle-sidebar").setAttribute("aria-pressed", String(collapsed));
}

function wireGlobalControls() {
	$("tab-notes").onclick = () => void run(() => switchTab("notes"));
	$("tab-board").onclick = () => void run(() => switchTab("board"));
	$("toggle-sidebar").onclick = toggleSidebar;
	$("toggle-theme").onclick = toggleTheme;
	$("refresh").onclick = () =>
		void run(() =>
			appState.tab === "notes" ? notes.refresh(true) : board.refresh(true),
		);
	$("toggle-help").onclick = () => setHelpOpen($("help-modal").hidden);
	$("help-close").onclick = () => setHelpOpen(false);
	$("help-modal").onclick = (event) => {
		if (event.target === $("help-modal")) setHelpOpen(false);
	};

	document.addEventListener("keydown", (event) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		if (event.key === "Escape") {
			if (!$("help-modal").hidden) {
				setHelpOpen(false);
				return;
			}
			if (isTypingTarget(event.target)) {
				event.target.blur();
				return;
			}
			if (document.body.classList.contains("notes-detail-open")) {
				document.body.classList.remove("notes-detail-open");
				return;
			}
			if (document.body.classList.contains("board-detail-open")) {
				document.body.classList.remove("board-detail-open");
				return;
			}
			return;
		}

		if (isTypingTarget(event.target)) return;

		switch (event.key) {
			case "1":
				event.preventDefault();
				void run(() => switchTab("notes"));
				break;
			case "2":
				event.preventDefault();
				void run(() => switchTab("board"));
				break;
			case "/":
				event.preventDefault();
				if (appState.tab === "notes") notes.focusSearch();
				else board.focusSearch();
				break;
			case "j":
				event.preventDefault();
				if (appState.tab === "notes") notes.stepSelection(1);
				else board.stepSelection(1);
				break;
			case "k":
				event.preventDefault();
				if (appState.tab === "notes") notes.stepSelection(-1);
				else board.stepSelection(-1);
				break;
			case "[":
				event.preventDefault();
				toggleSidebar();
				break;
			case "r":
				if (appState.tab === "notes") {
					event.preventDefault();
					notes.toggleRevisions();
				}
				break;
			case "R":
				event.preventDefault();
				void run(() =>
					appState.tab === "notes" ? notes.refresh(true) : board.refresh(true),
				);
				break;
			case "d":
				if (appState.tab === "notes") {
					event.preventDefault();
					notes.toggleDiff();
				}
				break;
			case "m":
				if (appState.tab === "notes") {
					event.preventDefault();
					notes.toggleRaw();
				}
				break;
			case "t":
				event.preventDefault();
				toggleTheme();
				break;
			case "?":
				event.preventDefault();
				setHelpOpen($("help-modal").hidden);
				break;
		}
	});
}

async function start() {
	initTheme();
	wireGlobalControls();
	if (!token) {
		throw new Error(
			"This link has no viewing key. Open the viewer again with /notes web or /board viewer.",
		);
	}

	const meta = await api("/api/meta");
	appState.meta = meta;
	appState.sessionLabels = meta.sessionLabels ?? {};

	const folderEl = $("masthead-folder");
	if (meta.folderLabel) {
		folderEl.textContent = meta.folderLabel;
		folderEl.title = meta.context.folder;
		folderEl.hidden = false;
	}

	// Pick initial tab: honor explicit hash param, else prefer Notes when present.
	const explicitTab = initialHash.get("tab");
	const initialTab =
		explicitTab === "board" || explicitTab === "notes"
			? explicitTab
			: initialHash.get("thread")
				? "board"
				: meta.hasNotes
					? "notes"
					: meta.hasBoard
						? "board"
						: "notes";

	await switchTab(initialTab);
}

void run(start);

setInterval(() => {
	if (document.hidden || !$("live").checked || busy) return;
	if (appState.tab === "notes" && notesInitialized) {
		void run(() => notes.refresh(false));
	} else if (
		appState.tab === "board" &&
		appState.board.initialized &&
		!appState.board.changed
	) {
		void run(() => board.refresh(false));
	}
}, 5000);
