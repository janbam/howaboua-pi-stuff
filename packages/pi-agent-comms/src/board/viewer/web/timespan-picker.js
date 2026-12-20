import { node } from "./markdown.js";

const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];
const MONTH_SHORT = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const FIVE_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

const MONTH_LOOKUP = new Map(
	MONTH_SHORT.flatMap((short, index) => [
		[short.toLowerCase(), index + 1],
		[MONTH_NAMES[index].toLowerCase(), index + 1],
		// Accept German month abbreviations/names as a thoughtful convenience.
		...(index === 2 ? [["mär", 3], ["maerz", 3], ["märz", 3]] : []),
		...(index === 4 ? [["mai", 5]] : []),
		...(index === 9 ? [["okt", 10], ["oktober", 10]] : []),
		...(index === 11 ? [["dez", 12], ["dezember", 12]] : []),
	]),
);

const pad2 = (n) => String(n).padStart(2, "0");

/** Return today's local date+time tuple. */
function nowLocal() {
	const d = new Date();
	return {
		y: d.getFullYear(),
		m: d.getMonth() + 1,
		d: d.getDate(),
		hh: d.getHours(),
		mm: d.getMinutes(),
	};
}

/** DST-immune integer day index for calendar arithmetic and comparisons. */
function daySerial(y, m, d) {
	return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Convert a local tuple to a minute-precision UTC ISO-8601 string. */
function localToUtcMinuteIso(dt) {
	if (!dt) return "";
	const date = new Date(dt.y, dt.m - 1, dt.d, dt.hh, dt.mm, 0, 0);
	if (Number.isNaN(date.getTime())) return "";
	return `${date.toISOString().slice(0, 16)}Z`;
}

/** Convert a local tuple to UTC epoch minutes matching `/api/notes/activity`. */
function localToEpochMinute(dt) {
	const date = new Date(dt.y, dt.m - 1, dt.d, dt.hh, dt.mm, 0, 0);
	return Math.floor(date.getTime() / 60_000);
}

/** Parse a UTC ISO string into a local date+time tuple. */
function utcIsoToLocal(iso) {
	if (!iso) return null;
	const parsed = new Date(iso);
	if (Number.isNaN(parsed.getTime())) return null;
	return {
		y: parsed.getFullYear(),
		m: parsed.getMonth() + 1,
		d: parsed.getDate(),
		hh: parsed.getHours(),
		mm: parsed.getMinutes(),
	};
}

/** Validate a real Gregorian calendar date (rejects e.g. Feb 30). */
function isValidDate(y, m, d) {
	if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d))
		return false;
	if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
	const test = new Date(y, m - 1, d);
	return (
		test.getFullYear() === y &&
		test.getMonth() === m - 1 &&
		test.getDate() === d
	);
}

/** Compute ISO-8601 week number (Monday-first, 1..53). */
function isoWeekNumber(y, m, d) {
	const target = new Date(Date.UTC(y, m - 1, d));
	const dayNum = (target.getUTCDay() + 6) % 7;
	target.setUTCDate(target.getUTCDate() - dayNum + 3);
	const firstThursday = target.valueOf();
	target.setUTCMonth(0, 1);
	if (target.getUTCDay() !== 4) {
		target.setUTCMonth(0, 1 + ((4 - target.getUTCDay() + 7) % 7));
	}
	return 1 + Math.ceil((firstThursday - target.valueOf()) / 604_800_000);
}

function dateKey(y, m, d) {
	return `${y}-${pad2(m)}-${pad2(d)}`;
}

function monthKey(y, m) {
	return `${y}-${pad2(m)}`;
}

function hourKey(y, m, d, hh) {
	return `${y}-${pad2(m)}-${pad2(d)}:${pad2(hh)}`;
}

function formatDateInput(dt) {
	return dt ? `${dt.y}-${pad2(dt.m)}-${pad2(dt.d)}` : "";
}

function formatTimeInput(dt) {
	return dt ? `${pad2(dt.hh)}:${pad2(dt.mm)}` : "";
}

function sameDay(a, b) {
	return Boolean(a && b && a.y === b.y && a.m === b.m && a.d === b.d);
}

function compareLocal(a, b) {
	return (
		daySerial(a.y, a.m, a.d) - daySerial(b.y, b.m, b.d) ||
		a.hh - b.hh ||
		a.mm - b.mm
	);
}

/** Format a compact, human-readable summary chip for the active timespan. */
export function formatTimespanLabel(fromIso, toIso) {
	const from = utcIsoToLocal(fromIso);
	const to = utcIsoToLocal(toIso);
	if (!from && !to) return "";

	const now = nowLocal();
	const fmtDate = (dt, showYear) =>
		`${MONTH_SHORT[dt.m - 1]} ${dt.d}${showYear ? `, ${dt.y}` : ""}`;
	const isStartOfDay = (dt) => dt.hh === 0 && dt.mm === 0;
	const isEndOfDay = (dt) => dt.hh === 23 && dt.mm === 59;
	const showYear =
		(from && from.y !== now.y) || (to && to.y !== now.y) || false;

	if (from && !to) {
		const dayPart = sameDay(from, now) ? "Today" : fmtDate(from, showYear);
		const timePart = isStartOfDay(from) ? "" : ` ${formatTimeInput(from)}`;
		return `${dayPart}${timePart} → Now`;
	}
	if (!from && to) {
		const timePart = isEndOfDay(to) ? "" : ` ${formatTimeInput(to)}`;
		return `Until ${fmtDate(to, showYear)}${timePart}`;
	}
	if (sameDay(from, to)) {
		const dayPart = sameDay(from, now) ? "Today" : fmtDate(from, showYear);
		if (isStartOfDay(from) && isEndOfDay(to)) return dayPart;
		return `${dayPart} · ${formatTimeInput(from)}–${formatTimeInput(to)}`;
	}
	const includeTimes = !isStartOfDay(from) || !isEndOfDay(to);
	const left = `${fmtDate(from, showYear)}${includeTimes ? ` ${formatTimeInput(from)}` : ""}`;
	const right = `${fmtDate(to, showYear)}${includeTimes ? ` ${formatTimeInput(to)}` : ""}`;
	return `${left} – ${right}`;
}

/** Parse flexible keyboard time strings (`14:20`, `9:5`, `1420`, `930`, `14`, `24:00`). */
function parseFlexibleTime(raw) {
	const s = raw.trim();
	if (!s) return { empty: true };
	const colon = s.match(/^(\d{1,2}):(\d{1,2})$/);
	if (colon) {
		const hh = Number.parseInt(colon[1], 10);
		const mm = Number.parseInt(colon[2], 10);
		if (hh === 24 && mm === 0) return { hh: 23, mm: 59 };
		if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return { hh, mm };
		return null;
	}
	if (/^\d{1,2}$/.test(s)) {
		const hh = Number.parseInt(s, 10);
		if (hh === 24) return { hh: 23, mm: 59 };
		if (hh >= 0 && hh <= 23) return { hh, mm: 0 };
		return null;
	}
	if (/^\d{3,4}$/.test(s)) {
		const hh = Number.parseInt(s.slice(0, -2), 10);
		const mm = Number.parseInt(s.slice(-2), 10);
		if (hh === 24 && mm === 0) return { hh: 23, mm: 59 };
		if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return { hh, mm };
		return null;
	}
	return null;
}

function expandYear(rawYear) {
	const n = Number.parseInt(rawYear, 10);
	return rawYear.length === 2 ? 2000 + n : n;
}

/**
 * Parse flexible date (or combined date + time) strings such as:
 * `2026-12-20`, `2026-12-20 14:20`, `20.12.2026`, `20.12.`, `20.12 14:20`,
 * `12/20`, `20 Dec`, `Dec 20 2026`.
 */
function parseFlexibleDate(raw, defaultYear) {
	const trimmed = raw.trim();
	if (!trimmed) return { empty: true };

	// Peel off an optional trailing time token (e.g. "2026-12-20 14:20" or "2026-12-20T14:20").
	let datePart = trimmed;
	let time = null;
	const timeTrail = trimmed.match(/^(.*?)(?:[T\s]+)(\d{1,2}:\d{1,2})$/);
	if (timeTrail) {
		const parsedTime = parseFlexibleTime(timeTrail[2]);
		if (parsedTime && !parsedTime.empty) {
			datePart = timeTrail[1].trim();
			time = parsedTime;
		}
	}

	// ISO: YYYY-MM-DD
	const iso = datePart.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
	if (iso) {
		const y = Number.parseInt(iso[1], 10);
		const m = Number.parseInt(iso[2], 10);
		const d = Number.parseInt(iso[3], 10);
		return isValidDate(y, m, d) ? { y, m, d, time } : null;
	}

	// Dot-separated (German/EU): DD.MM.YYYY, DD.MM.YY, DD.MM., DD.MM
	const dot = datePart.match(/^(\d{1,2})\.(\d{1,2})\.?(?:(\d{2}|\d{4}))?$/);
	if (dot) {
		const d = Number.parseInt(dot[1], 10);
		const m = Number.parseInt(dot[2], 10);
		const y = dot[3] ? expandYear(dot[3]) : defaultYear;
		return isValidDate(y, m, d) ? { y, m, d, time } : null;
	}

	// Slash-separated: MM/DD/YYYY or MM/DD
	const slash = datePart.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
	if (slash) {
		const m = Number.parseInt(slash[1], 10);
		const d = Number.parseInt(slash[2], 10);
		const y = slash[3] ? expandYear(slash[3]) : defaultYear;
		return isValidDate(y, m, d) ? { y, m, d, time } : null;
	}

	// Named month: "20 Dec [2026]" or "Dec 20[, 2026]"
	const dmy = datePart.match(
		/^(\d{1,2})\s+([a-zA-ZäöüÄÖÜ]+)\.?(?:\s*,?\s*(\d{2}|\d{4}))?$/,
	);
	if (dmy) {
		const d = Number.parseInt(dmy[1], 10);
		const m = MONTH_LOOKUP.get(dmy[2].toLowerCase());
		const y = dmy[3] ? expandYear(dmy[3]) : defaultYear;
		return m && isValidDate(y, m, d) ? { y, m, d, time } : null;
	}
	const mdy = datePart.match(
		/^([a-zA-ZäöüÄÖÜ]+)\.?\s+(\d{1,2})(?:\s*,?\s*(\d{2}|\d{4}))?$/,
	);
	if (mdy) {
		const m = MONTH_LOOKUP.get(mdy[1].toLowerCase());
		const d = Number.parseInt(mdy[2], 10);
		const y = mdy[3] ? expandYear(mdy[3]) : defaultYear;
		return m && isValidDate(y, m, d) ? { y, m, d, time } : null;
	}

	return null;
}

const DATE_SLOTS = [0, 1, 2, 3, 5, 6, 8, 9];
const TIME_SLOTS = [0, 1, 3, 4];

function daysInMonth(y, m) {
	return new Date(y, m, 0).getDate();
}

function clampDay(y, m, d) {
	return Math.max(1, Math.min(daysInMonth(y, m), d));
}

/** Snap a raw caret index onto the next valid digit slot in `slots` (or `slots.at(-1) + 1` at end). */
function normalizeMaskSlot(pos, slots, wrapEnd = false) {
	const endPos = slots[slots.length - 1] + 1;
	if (pos >= endPos) return wrapEnd ? slots[0] : endPos;
	for (const s of slots) {
		if (s >= pos) return s;
	}
	return slots[slots.length - 1];
}

function prevMaskSlot(pos, slots) {
	for (let i = slots.length - 1; i >= 0; i--) {
		if (slots[i] < pos) return slots[i];
	}
	return slots[0];
}

function nextMaskSlot(pos, slots) {
	for (const s of slots) {
		if (s > pos) return s;
	}
	return slots[slots.length - 1] + 1;
}

/** Overwrite a single digit in `HH:MM` while keeping `:` permanently fixed and time always valid. */
function overwriteTimeMaskDigit(currentStr, rawPos, digitChar) {
	const chars = currentStr.split("");
	const d = Number.parseInt(digitChar, 10);
	const slot = normalizeMaskSlot(rawPos, TIME_SLOTS, true);

	if (slot === 0) {
		if (d <= 2) {
			chars[0] = digitChar;
			if (d === 2 && Number(chars[1]) > 3) chars[1] = "3";
			return { value: chars.join(""), nextPos: 1 };
		}
		// Smart single-digit hour (3..9 -> 03..09) and hop straight over `:`.
		chars[0] = "0";
		chars[1] = digitChar;
		return { value: chars.join(""), nextPos: 3 };
	}
	if (slot === 1) {
		if (chars[0] === "2" && d > 3) return null;
		chars[1] = digitChar;
		return { value: chars.join(""), nextPos: 3 };
	}
	if (slot === 3) {
		if (d <= 5) {
			chars[3] = digitChar;
			return { value: chars.join(""), nextPos: 4 };
		}
		// Smart single-digit minute (6..9 -> :06..:09).
		chars[3] = "0";
		chars[4] = digitChar;
		return { value: chars.join(""), nextPos: 5 };
	}
	// slot === 4
	chars[4] = digitChar;
	return { value: chars.join(""), nextPos: 5 };
}

/** Overwrite a single digit in `YYYY-MM-DD` while keeping `-` permanently fixed and clamping calendar days. */
function overwriteDateMaskDigit(currentStr, rawPos, digitChar) {
	const chars = currentStr.split("");
	const d = Number.parseInt(digitChar, 10);
	const slot = normalizeMaskSlot(rawPos, DATE_SLOTS, true);

	const readParts = () => ({
		y: Number.parseInt(chars.slice(0, 4).join(""), 10),
		m: Number.parseInt(chars.slice(5, 7).join(""), 10),
		day: Number.parseInt(chars.slice(8, 10).join(""), 10),
	});
	const writeClampedDay = () => {
		const { y, m, day } = readParts();
		if (y >= 1970 && y <= 2100 && m >= 1 && m <= 12) {
			const clamped = pad2(clampDay(y, m, day));
			chars[8] = clamped[0];
			chars[9] = clamped[1];
		}
	};

	if (slot <= 3) {
		chars[slot] = digitChar;
		writeClampedDay();
		return { value: chars.join(""), nextPos: nextMaskSlot(slot, DATE_SLOTS) };
	}
	if (slot === 5) {
		if (d === 0) {
			chars[5] = "0";
			if (chars[6] === "0") chars[6] = "1";
			writeClampedDay();
			return { value: chars.join(""), nextPos: 6 };
		}
		if (d === 1) {
			chars[5] = "1";
			if (Number(chars[6]) > 2) chars[6] = "2";
			writeClampedDay();
			return { value: chars.join(""), nextPos: 6 };
		}
		// Smart single-digit month (2..9 -> 02..09) and hop straight over `-`.
		chars[5] = "0";
		chars[6] = digitChar;
		writeClampedDay();
		return { value: chars.join(""), nextPos: 8 };
	}
	if (slot === 6) {
		if (chars[5] === "0" && d === 0) return null;
		if (chars[5] === "1" && d > 2) return null;
		chars[6] = digitChar;
		writeClampedDay();
		return { value: chars.join(""), nextPos: 8 };
	}

	const { y, m } = readParts();
	const safeY = y >= 1970 && y <= 2100 ? y : new Date().getFullYear();
	const safeM = m >= 1 && m <= 12 ? m : 1;
	const maxDay = daysInMonth(safeY, safeM);
	const maxTens = Math.floor(maxDay / 10);

	if (slot === 8) {
		if (d <= maxTens) {
			chars[8] = digitChar;
			const curOnes = Number(chars[9]);
			if (d === 0 && curOnes === 0) chars[9] = "1";
			else if (d * 10 + curOnes > maxDay) chars[9] = String(maxDay % 10);
			return { value: chars.join(""), nextPos: 9 };
		}
		// Smart single-digit day (e.g. 4..9 -> 04..09).
		chars[8] = "0";
		chars[9] = digitChar;
		return { value: chars.join(""), nextPos: 10 };
	}
	// slot === 9
	const candDay = Number(chars[8]) * 10 + d;
	if (candDay < 1 || candDay > maxDay) return null;
	chars[9] = digitChar;
	return { value: chars.join(""), nextPos: 10 };
}

/** Build the 6×7 Monday-first calendar matrix (with ISO week numbers) for a month. */
function buildMonthRows(year, month) {
	const firstOfMonth = new Date(year, month - 1, 1);
	const leadingDays = (firstOfMonth.getDay() + 6) % 7;
	const rows = [];
	const startDate = new Date(year, month - 1, 1 - leadingDays);

	for (let r = 0; r < 6; r++) {
		const days = [];
		for (let c = 0; c < 7; c++) {
			const cell = new Date(
				startDate.getFullYear(),
				startDate.getMonth(),
				startDate.getDate() + r * 7 + c,
			);
			days.push({
				y: cell.getFullYear(),
				m: cell.getMonth() + 1,
				d: cell.getDate(),
				inMonth: cell.getMonth() + 1 === month,
			});
		}
		// Skip a trailing 6th row when it belongs completely to the next month.
		if (r === 5 && !days[0].inMonth) break;
		const mon = days[0];
		rows.push({
			week: isoWeekNumber(mon.y, mon.m, mon.d),
			mon,
			sun: days[6],
			days,
		});
	}
	return rows;
}

/** Index UTC epoch-minute arrays into local day, month, and hour lookup maps. */
function indexActivityMinutes(minutes) {
	const days = new Map();
	const months = new Map();
	const hours = new Map();
	for (const epochMin of minutes) {
		const dt = new Date(epochMin * 60_000);
		const y = dt.getFullYear();
		const m = dt.getMonth() + 1;
		const d = dt.getDate();
		const hh = dt.getHours();
		const dk = dateKey(y, m, d);
		const mk = monthKey(y, m);
		const hk = hourKey(y, m, d, hh);
		days.set(dk, (days.get(dk) ?? 0) + 1);
		months.set(mk, (months.get(mk) ?? 0) + 1);
		hours.set(hk, (hours.get(hk) ?? 0) + 1);
	}
	return { days, months, hours };
}

/** Create an inline SVG lock icon (locked or unlocked). */
function createLockSvg(locked) {
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", "13");
	svg.setAttribute("height", "13");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "1.5");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");

	const rect = document.createElementNS(ns, "rect");
	rect.setAttribute("x", "3");
	rect.setAttribute("y", "7.2");
	rect.setAttribute("width", "10");
	rect.setAttribute("height", "6.8");
	rect.setAttribute("rx", "1.6");

	const shackle = document.createElementNS(ns, "path");
	shackle.setAttribute(
		"d",
		locked ? "M5.2 7.2V5a2.8 2.8 0 0 1 5.6 0v2.2" : "M5.2 7.2V5a2.8 2.8 0 0 1 5.3-1.2",
	);

	svg.append(rect, shackle);
	return svg;
}

/**
 * Create the non-modal docked Timespan Picker controller.
 *
 * Keeps the panel positioned above the live-updating notes stream so the user
 * can scroll and inspect notes while adjusting dates, weeks, or hours.
 *
 * Selection model:
 * - `To` starts locked to `Now` (live upper bound): tapping a day sets `From`,
 *   giving `[day 00:00 → Now]`.
 * - Unlocking `To` enables closest-endpoint tapping: tapping any day moves
 *   whichever endpoint (`From` or `To`) is closer, extending or refining the range.
 * - Dragging across days or week pills paints an explicit `[start → end]` range.
 */
export function createTimespanPicker({
	container,
	onChange,
	onClose,
}) {
	const today = nowLocal();
	const state = {
		open: false,
		from: null,
		to: null,
		toLockedToNow: true,
		fromTimeCustomized: false,
		toTimeCustomized: false,
		viewYear: today.y,
		viewMonth: today.m,
		monthPickerOpen: false,
		activeTimeEnd: "from",
		mobileSurface: "calendar",
		armedTouchInput: null,
		activity: {
			loaded: false,
			filtered: false,
			allMinutes: [],
			matchingMinutes: [],
			allIdx: { days: new Map(), months: new Map(), hours: new Map() },
			matchIdx: { days: new Map(), months: new Map(), hours: new Map() },
		},
	};

	let drag = null;
	let cleanupDragListeners = null;
	let lastActivitySig = "";

	/** Detach active calendar drag listeners and optionally restore pre-drag bounds. */
	function cancelDrag(revertPreview = false) {
		if (!drag) return;
		const snapshot = drag.snapshot;
		drag = null;
		cleanupDragListeners?.();
		cleanupDragListeners = null;
		if (revertPreview && snapshot) {
			state.from = snapshot.from;
			state.to = snapshot.to;
			state.toLockedToNow = snapshot.toLockedToNow;
			state.fromTimeCustomized = snapshot.fromTimeCustomized;
			state.toTimeCustomized = snapshot.toTimeCustomized;
			if (state.open) render();
		}
	}

	function isEditingEndpointInput() {
		const active = document.activeElement;
		return Boolean(
			active instanceof HTMLInputElement &&
				container.contains(active) &&
				active.classList.contains("tp-input"),
		);
	}

	/** Sync picker state from external filter values (`appState.notes.filters`). */
	function syncFromExternal(fromIso, toIso) {
		cancelDrag(false);
		const nextFrom = utcIsoToLocal(fromIso);
		const nextTo = utcIsoToLocal(toIso);
		state.from = nextFrom;
		state.to = nextTo;
		state.toLockedToNow = !nextTo;
		state.fromTimeCustomized = Boolean(
			nextFrom && (nextFrom.hh !== 0 || nextFrom.mm !== 0),
		);
		state.toTimeCustomized = Boolean(
			nextTo && (nextTo.hh !== 23 || nextTo.mm !== 59),
		);
		if (state.toLockedToNow) state.activeTimeEnd = "from";
		const anchor = nextFrom ?? nextTo ?? nowLocal();
		state.viewYear = anchor.y;
		state.viewMonth = anchor.m;
		state.monthPickerOpen = false;
		if (state.open) render();
	}

	/** Feed fresh `/api/notes/activity` payload to power dots and live range counts. */
	function setActivity(payload) {
		const allMinutes = Array.isArray(payload?.allMinutes)
			? payload.allMinutes
			: [];
		const filtered = Boolean(payload?.filtered);
		const matchingMinutes =
			filtered && Array.isArray(payload?.matchingMinutes)
				? payload.matchingMinutes
				: allMinutes;
		const sig = `${filtered ? "1" : "0"}:${allMinutes.join(",")}|${filtered ? matchingMinutes.join(",") : ""}`;
		if (state.activity.loaded && sig === lastActivitySig) return;
		lastActivitySig = sig;

		const allIdx = indexActivityMinutes(allMinutes);
		const matchIdx = filtered ? indexActivityMinutes(matchingMinutes) : allIdx;
		state.activity = {
			loaded: true,
			filtered,
			allMinutes,
			matchingMinutes,
			allIdx,
			matchIdx,
		};
		if (!state.open || drag) return;
		// Never destroy a focused input during live background refreshes.
		if (isEditingEndpointInput()) {
			refreshNonEndpointSections();
		} else {
			render();
		}
	}

	function emitChange() {
		const fromIso = state.from ? localToUtcMinuteIso(state.from) : "";
		const toIso =
			!state.toLockedToNow && state.to ? localToUtcMinuteIso(state.to) : "";
		onChange({ from: fromIso, to: toIso });
	}

	/** Ensure `from <= to` whenever both endpoints are concrete. */
	function normalizeOrder() {
		if (!state.from || state.toLockedToNow || !state.to) return;
		if (compareLocal(state.from, state.to) <= 0) return;
		if (sameDay(state.from, state.to)) {
			const tmpHh = state.from.hh;
			const tmpMm = state.from.mm;
			state.from.hh = state.to.hh;
			state.from.mm = state.to.mm;
			state.to.hh = tmpHh;
			state.to.mm = tmpMm;
		} else {
			const prevFrom = state.from;
			const prevTo = state.to;
			state.from = {
				y: prevTo.y,
				m: prevTo.m,
				d: prevTo.d,
				hh: state.fromTimeCustomized ? prevFrom.hh : 0,
				mm: state.fromTimeCustomized ? prevFrom.mm : 0,
			};
			state.to = {
				y: prevFrom.y,
				m: prevFrom.m,
				d: prevFrom.d,
				hh: state.toTimeCustomized ? prevTo.hh : 23,
				mm: state.toTimeCustomized ? prevTo.mm : 59,
			};
		}
	}

	function countMinutesInRange(minutes) {
		const minBound = state.from ? localToEpochMinute(state.from) : -Infinity;
		const maxBound =
			!state.toLockedToNow && state.to
				? localToEpochMinute(state.to)
				: Infinity;
		let count = 0;
		for (const m of minutes) {
			if (m >= minBound && m <= maxBound) count++;
		}
		return count;
	}

	function buildCountSummary() {
		if (!state.activity.loaded) return "Loading…";
		const { filtered, allMinutes, matchingMinutes } = state.activity;
		const hasSpan = Boolean(state.from || (!state.toLockedToNow && state.to));
		const allInRange = countMinutesInRange(allMinutes);
		const matchInRange = filtered
			? countMinutesInRange(matchingMinutes)
			: allInRange;

		if (filtered) {
			return hasSpan
				? `${matchInRange} matching · ${allInRange} in range`
				: `${matchInRange} matching · ${allInRange} total`;
		}
		if (hasSpan) {
			return `${allInRange} in range · ${allMinutes.length} total`;
		}
		return `${allMinutes.length} ${allMinutes.length === 1 ? "note" : "notes"}`;
	}

	/** Apply a single calendar day tap using locked-to-Now, closest-endpoint, and re-tap single-day rules. */
	function handleDayTap(y, m, d) {
		const fromHh = state.fromTimeCustomized && state.from ? state.from.hh : 0;
		const fromMm = state.fromTimeCustomized && state.from ? state.from.mm : 0;
		const toHh = state.toTimeCustomized && state.to ? state.to.hh : 23;
		const toMm = state.toTimeCustomized && state.to ? state.to.mm : 59;

		if (state.toLockedToNow) {
			// Tapping the already-selected From day a second time collapses to that single whole day.
			if (
				state.from &&
				state.from.y === y &&
				state.from.m === m &&
				state.from.d === d
			) {
				state.toLockedToNow = false;
				state.from = { y, m, d, hh: 0, mm: 0 };
				state.to = { y, m, d, hh: 23, mm: 59 };
				state.fromTimeCustomized = false;
				state.toTimeCustomized = false;
				state.activeTimeEnd = "from";
			} else {
				state.from = { y, m, d, hh: fromHh, mm: fromMm };
				state.to = null;
				state.activeTimeEnd = "from";
			}
		} else if (!state.from && !state.to) {
			state.from = { y, m, d, hh: 0, mm: 0 };
			state.to = { y, m, d, hh: 23, mm: 59 };
			state.fromTimeCustomized = false;
			state.toTimeCustomized = false;
		} else if (state.from && !state.to) {
			const sD = daySerial(y, m, d);
			const sF = daySerial(state.from.y, state.from.m, state.from.d);
			if (sD < sF) {
				state.to = {
					y: state.from.y,
					m: state.from.m,
					d: state.from.d,
					hh: toHh,
					mm: toMm,
				};
				state.from = { y, m, d, hh: fromHh, mm: fromMm };
			} else {
				state.to = { y, m, d, hh: toHh, mm: toMm };
			}
		} else if (!state.from && state.to) {
			const sD = daySerial(y, m, d);
			const sT = daySerial(state.to.y, state.to.m, state.to.d);
			if (sD > sT) {
				state.from = {
					y: state.to.y,
					m: state.to.m,
					d: state.to.d,
					hh: fromHh,
					mm: fromMm,
				};
				state.to = { y, m, d, hh: toHh, mm: toMm };
			} else {
				state.from = { y, m, d, hh: fromHh, mm: fromMm };
			}
		} else {
			// Both endpoints exist: re-tapping either boundary narrows to that single whole day;
			// otherwise move whichever endpoint is closer to the tapped day.
			const sD = daySerial(y, m, d);
			const sF = daySerial(state.from.y, state.from.m, state.from.d);
			const sT = daySerial(state.to.y, state.to.m, state.to.d);
			if (sF !== sT && (sD === sF || sD === sT)) {
				state.from = { y, m, d, hh: 0, mm: 0 };
				state.to = { y, m, d, hh: 23, mm: 59 };
				state.fromTimeCustomized = false;
				state.toTimeCustomized = false;
				state.activeTimeEnd = "from";
			} else if (sD < sF) {
				state.from = { y, m, d, hh: fromHh, mm: fromMm };
				state.activeTimeEnd = "from";
			} else if (sD > sT) {
				state.to = { y, m, d, hh: toHh, mm: toMm };
				state.activeTimeEnd = "to";
			} else {
				const distFrom = sD - sF;
				const distTo = sT - sD;
				if (distFrom < distTo) {
					state.from = { y, m, d, hh: fromHh, mm: fromMm };
					state.activeTimeEnd = "from";
				} else {
					state.to = { y, m, d, hh: toHh, mm: toMm };
					state.activeTimeEnd = "to";
				}
			}
		}

		normalizeOrder();
		render();
		emitChange();
	}

	/** Apply a single week-gutter tap (current week keeps live Now when locked). */
	function handleWeekTap(mon, sun) {
		const now = nowLocal();
		const sNow = daySerial(now.y, now.m, now.d);
		const sMon = daySerial(mon.y, mon.m, mon.d);
		const sSun = daySerial(sun.y, sun.m, sun.d);
		const isCurrentWeek = sMon <= sNow && sNow <= sSun;

		state.from = { y: mon.y, m: mon.m, d: mon.d, hh: 0, mm: 0 };
		state.fromTimeCustomized = false;
		state.toTimeCustomized = false;
		if (state.toLockedToNow && isCurrentWeek) {
			state.to = null;
			state.activeTimeEnd = "from";
		} else {
			state.toLockedToNow = false;
			state.to = { y: sun.y, m: sun.m, d: sun.d, hh: 23, mm: 59 };
		}
		render();
		emitChange();
	}

	/** Paint a drag selection across days or week rows, unlocking `To`. */
	function applyDragSpan(startDay, endDay) {
		const sA = daySerial(startDay.y, startDay.m, startDay.d);
		const sB = daySerial(endDay.y, endDay.m, endDay.d);
		const lo = sA <= sB ? startDay : endDay;
		const hi = sA <= sB ? endDay : startDay;
		state.toLockedToNow = false;
		state.from = { y: lo.y, m: lo.m, d: lo.d, hh: 0, mm: 0 };
		state.to = { y: hi.y, m: hi.m, d: hi.d, hh: 23, mm: 59 };
		state.fromTimeCustomized = false;
		state.toTimeCustomized = false;
		// Patch visual range classes and count in-place so touch pointer targets stay mounted.
		updateDragPreviewInPlace(Math.min(sA, sB), Math.max(sA, sB));
	}

	/** Update calendar highlight classes and count badge without replacing DOM nodes mid-drag. */
	function updateDragPreviewInPlace(sLo, sHi) {
		const badge = container.querySelector(".tp-count-badge");
		if (badge) badge.textContent = buildCountSummary();
		for (const btn of container.querySelectorAll(".tp-day-btn")) {
			const parts = btn.dataset.day?.split("-").map(Number);
			if (!parts || parts.length !== 3) continue;
			const sCell = daySerial(parts[0], parts[1], parts[2]);
			btn.classList.remove(
				"is-range-single",
				"is-range-start",
				"is-range-end",
				"is-range-live-end",
				"is-in-range",
			);
			if (sCell === sLo && sCell === sHi) btn.classList.add("is-range-single");
			else if (sCell === sLo) btn.classList.add("is-range-start");
			else if (sCell === sHi) btn.classList.add("is-range-end");
			else if (sCell > sLo && sCell < sHi) btn.classList.add("is-in-range");
		}
		for (const btn of container.querySelectorAll(".tp-wk-btn")) {
			const mon = btn.dataset.wkMon?.split("-").map(Number);
			const sun = btn.dataset.wkSun?.split("-").map(Number);
			if (!mon || !sun) continue;
			const sMon = daySerial(mon[0], mon[1], mon[2]);
			const sSun = daySerial(sun[0], sun[1], sun[2]);
			btn.classList.toggle("is-week-selected", sLo <= sMon && sHi >= sSun);
		}
	}

	/** Unlock `To` with a sensible concrete timestamp (today 23:59 or `from`'s day). */
	function unlockTo(focusTime = false) {
		if (!state.toLockedToNow) return;
		const now = nowLocal();
		let target = {
			y: now.y,
			m: now.m,
			d: now.d,
			hh: focusTime ? now.hh : 23,
			mm: focusTime ? now.mm : 59,
		};
		if (state.from && compareLocal(state.from, target) > 0) {
			target = {
				y: state.from.y,
				m: state.from.m,
				d: state.from.d,
				hh: 23,
				mm: 59,
			};
		}
		state.toLockedToNow = false;
		state.to = target;
		state.toTimeCustomized = focusTime;
		if (focusTime) {
			state.activeTimeEnd = "to";
			state.mobileSurface = "time";
		}
		render();
		emitChange();
	}

	/** Lock `To` back to `Now` (live open upper bound). */
	function lockToNow() {
		state.toLockedToNow = true;
		state.to = null;
		state.toTimeCustomized = false;
		state.activeTimeEnd = "from";
		render();
		emitChange();
	}

	function clearTimespan() {
		state.from = null;
		state.to = null;
		state.toLockedToNow = true;
		state.fromTimeCustomized = false;
		state.toTimeCustomized = false;
		state.activeTimeEnd = "from";
		state.mobileSurface = "calendar";
		emitChange();
		setOpen(false);
	}

	function ensureEndpointForTimeEdit(end) {
		if (end === "from") {
			if (!state.from) {
				const base = state.to ?? nowLocal();
				state.from = { y: base.y, m: base.m, d: base.d, hh: 0, mm: 0 };
			}
			return state.from;
		}
		if (!state.to) {
			const base = state.from ?? nowLocal();
			state.to = { y: base.y, m: base.m, d: base.d, hh: 23, mm: 59 };
		}
		return state.to;
	}

	function setEndpointHour(end, hh) {
		const target = ensureEndpointForTimeEdit(end);
		if (!target) return;
		if (end === "to") {
			// When moving off untouched end-of-day 23:59, start on the crisp :00 mark.
			if (!state.toTimeCustomized && target.hh === 23 && target.mm === 59) {
				target.mm = 0;
			}
			target.hh = hh;
			state.toTimeCustomized = true;
		} else {
			target.hh = hh;
			state.fromTimeCustomized = true;
		}
		normalizeOrder();
		render();
		emitChange();
	}

	function setEndpointMinute(end, mm) {
		const target = ensureEndpointForTimeEdit(end);
		if (!target) return;
		target.mm = mm;
		if (end === "to") state.toTimeCustomized = true;
		else state.fromTimeCustomized = true;
		normalizeOrder();
		render();
		emitChange();
	}

	function nudgeEndpointMinute(end, delta) {
		const target = ensureEndpointForTimeEdit(end);
		if (!target) return;
		const total = Math.max(0, Math.min(23 * 60 + 59, target.hh * 60 + target.mm + delta));
		target.hh = Math.floor(total / 60);
		target.mm = total % 60;
		if (end === "to") state.toTimeCustomized = true;
		else state.fromTimeCustomized = true;
		normalizeOrder();
		render();
		emitChange();
	}

	/** Keep sibling endpoint inputs and clear buttons synced without disturbing `activeInput`. */
	function syncSiblingEndpointValues(activeInput) {
		const specs = [
			["from-date", formatDateInput(state.from), false],
			[
				"from-time",
				state.from ? formatTimeInput(state.from) : "",
				Boolean(state.from && !state.fromTimeCustomized),
			],
			["to-date", formatDateInput(state.to), false],
			[
				"to-time",
				state.to ? formatTimeInput(state.to) : "",
				Boolean(state.to && !state.toTimeCustomized),
			],
		];
		for (const [id, val, isDefaultTime] of specs) {
			const el = container.querySelector(`[data-field-id="${id}"]`);
			if (!(el instanceof HTMLInputElement) || el === activeInput) continue;
			el.value = val;
			el.dataset.formatted = val;
			if (id.endsWith("-time")) {
				el.classList.toggle("is-default-time", isDefaultTime);
			}
		}
		const fromClear = container.querySelector(".tp-mini-clear");
		if (fromClear instanceof HTMLButtonElement) {
			fromClear.hidden = !state.from;
		}
	}

	/** Apply a parsed masked date (`YYYY-MM-DD`) to `from` or `to`, optionally with a coupled pasted time and forced order swap. */
	function applyMaskedDateValue(
		end,
		str,
		inputEl,
		forceNormalize = false,
		overrideTime = null,
	) {
		const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
		if (!m) return false;
		const y = Number.parseInt(m[1], 10);
		const mo = Number.parseInt(m[2], 10);
		const d = Number.parseInt(m[3], 10);
		if (!isValidDate(y, mo, d)) return false;

		if (end === "to") state.toLockedToNow = false;
		const existing = end === "from" ? state.from : state.to;
		const fallbackHh = existing ? existing.hh : end === "from" ? 0 : 23;
		const fallbackMm = existing ? existing.mm : end === "from" ? 0 : 59;
		const candidate = {
			y,
			m: mo,
			d,
			hh: overrideTime ? overrideTime.hh : fallbackHh,
			mm: overrideTime ? overrideTime.mm : fallbackMm,
		};

		// Defer order swap while mid-editing one endpoint past the other unless Enter/paste committed it.
		const inverted =
			(end === "from" &&
				!state.toLockedToNow &&
				state.to &&
				compareLocal(candidate, state.to) > 0) ||
			(end === "to" && state.from && compareLocal(state.from, candidate) > 0);
		if (inverted && !forceNormalize) {
			return false;
		}

		if (inverted && overrideTime) {
			// Keep a pasted date+time pair intact when swapping across the opposite endpoint.
			if (end === "from") {
				const prevTo = state.to;
				const prevToCustom = state.toTimeCustomized;
				state.from = {
					y: prevTo.y,
					m: prevTo.m,
					d: prevTo.d,
					hh: prevToCustom ? prevTo.hh : 0,
					mm: prevToCustom ? prevTo.mm : 0,
				};
				state.fromTimeCustomized = prevToCustom;
				state.to = candidate;
				state.toTimeCustomized = true;
			} else {
				const prevFrom = state.from;
				const prevFromCustom = state.fromTimeCustomized;
				state.to = {
					y: prevFrom.y,
					m: prevFrom.m,
					d: prevFrom.d,
					hh: prevFromCustom ? prevFrom.hh : 23,
					mm: prevFromCustom ? prevFrom.mm : 59,
				};
				state.toTimeCustomized = prevFromCustom;
				state.from = candidate;
				state.fromTimeCustomized = true;
			}
		} else {
			if (end === "from") {
				state.from = candidate;
				if (overrideTime) state.fromTimeCustomized = true;
			} else {
				state.to = candidate;
				if (overrideTime) state.toTimeCustomized = true;
			}
			if (forceNormalize) normalizeOrder();
		}
		state.viewYear = candidate.y;
		state.viewMonth = candidate.m;

		const synced =
			end === "from" ? formatDateInput(state.from) : formatDateInput(state.to);
		inputEl.dataset.formatted = synced;
		if (forceNormalize && inputEl.value !== synced) inputEl.value = synced;
		syncSiblingEndpointValues(inputEl);
		refreshNonEndpointSections();
		emitChange();
		return true;
	}

	/** Apply a parsed masked time (`HH:MM`) to `from` or `to`, optionally forcing order swap on Enter. */
	function applyMaskedTimeValue(end, str, inputEl, forceNormalize = false) {
		const m = str.match(/^(\d{2}):(\d{2})$/);
		if (!m) return false;
		const hh = Number.parseInt(m[1], 10);
		const mm = Number.parseInt(m[2], 10);
		if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return false;

		const existing = end === "from" ? state.from : state.to;
		const base =
			existing ?? (end === "from" ? state.to : state.from) ?? nowLocal();
		const candidate = { y: base.y, m: base.m, d: base.d, hh, mm };

		const inverted =
			(end === "from" &&
				!state.toLockedToNow &&
				state.to &&
				compareLocal(candidate, state.to) > 0) ||
			(end === "to" && state.from && compareLocal(state.from, candidate) > 0);
		if (inverted && !forceNormalize) {
			return false;
		}

		if (end === "from") {
			state.from = candidate;
			state.fromTimeCustomized = true;
		} else {
			state.toLockedToNow = false;
			state.to = candidate;
			state.toTimeCustomized = true;
		}
		if (forceNormalize) normalizeOrder();

		const synced =
			end === "from" ? formatTimeInput(state.from) : formatTimeInput(state.to);
		inputEl.dataset.formatted = synced;
		if (forceNormalize && inputEl.value !== synced) inputEl.value = synced;
		inputEl.classList.remove("is-default-time");
		syncSiblingEndpointValues(inputEl);
		refreshNonEndpointSections();
		emitChange();
		return true;
	}

	/** Highlight one digit slot (`pos..pos+1`) or park caret at end-of-mask. */
	function selectMaskSlot(input, pos, slots) {
		const endPos = slots[slots.length - 1] + 1;
		if (pos >= endPos) {
			input.setSelectionRange(endPos, endPos);
		} else {
			const slot = normalizeMaskSlot(pos, slots, false);
			input.setSelectionRange(slot, slot + 1);
		}
	}

	/**
	 * Wire a fixed-separator overwrite mask input (`YYYY-MM-DD` or `HH:MM`).
	 * Separators (`-` or `:`) stay permanently fixed while digits overwrite slot-by-slot;
	 * supports ArrowUp/Down nudging, paste of flexible strings, Android `beforeinput`,
	 * and touch-first-tap surface switching without OS keyboard hijack.
	 */
	function wireMaskedEndpointInput(input, config) {
		const { fieldId, surface, end, kind } = config;
		const slots = kind === "date" ? DATE_SLOTS : TIME_SLOTS;
		const endPos = slots[slots.length - 1] + 1;

		input.dataset.fieldId = fieldId;
		input.inputMode = "numeric";
		input.maxLength = endPos;

		const seedMaskString = () => {
			if (kind === "date") {
				const base =
					(end === "from" ? state.from : state.to) ??
					(end === "from" ? state.to : state.from) ??
					nowLocal();
				return formatDateInput(base);
			}
			const existing = end === "from" ? state.from : state.to;
			if (existing) return formatTimeInput(existing);
			return end === "from" ? "00:00" : "23:59";
		};

		const currentMask = () =>
			input.value.length === endPos ? input.value : seedMaskString();

		const applyValue = (str, forceNormalize = false, overrideTime = null) =>
			kind === "date"
				? applyMaskedDateValue(end, str, input, forceNormalize, overrideTime)
				: applyMaskedTimeValue(end, str, input, forceNormalize);

		const handleDigit = (digitChar) => {
			const fullSelected =
				input.selectionStart === 0 && input.selectionEnd === input.value.length;
			const startPos =
				input.value.length !== endPos || fullSelected
					? slots[0]
					: (input.selectionStart ?? slots[0]);
			const res =
				kind === "date"
					? overwriteDateMaskDigit(currentMask(), startPos, digitChar)
					: overwriteTimeMaskDigit(currentMask(), startPos, digitChar);
			if (!res) return;
			input.value = res.value;
			selectMaskSlot(input, res.nextPos, slots);
			applyValue(res.value, false);
		};

		const handleNudge = (delta) => {
			const cur = currentMask();
			const pos = input.selectionStart ?? slots[0];
			if (kind === "time") {
				const hh = Number.parseInt(cur.slice(0, 2), 10);
				const mm = Number.parseInt(cur.slice(3, 5), 10);
				const onHours = pos <= 2;
				const nextTotal = Math.max(
					0,
					Math.min(23 * 60 + 59, hh * 60 + mm + (onHours ? delta * 60 : delta)),
				);
				const nextStr = `${pad2(Math.floor(nextTotal / 60))}:${pad2(nextTotal % 60)}`;
				input.value = nextStr;
				selectMaskSlot(input, onHours ? 0 : 3, slots);
				applyValue(nextStr, false);
			} else {
				let y = Number.parseInt(cur.slice(0, 4), 10);
				let m = Number.parseInt(cur.slice(5, 7), 10);
				let d = Number.parseInt(cur.slice(8, 10), 10);
				if (pos <= 4) {
					y = Math.max(1970, Math.min(2100, y + delta));
					d = clampDay(y, m, d);
				} else if (pos <= 7) {
					const dt = new Date(y, m - 1 + delta, 1);
					y = dt.getFullYear();
					m = dt.getMonth() + 1;
					d = clampDay(y, m, d);
				} else {
					const dt = new Date(y, m - 1, d + delta);
					y = dt.getFullYear();
					m = dt.getMonth() + 1;
					d = dt.getDate();
				}
				const nextStr = `${y}-${pad2(m)}-${pad2(d)}`;
				input.value = nextStr;
				selectMaskSlot(input, pos <= 4 ? 0 : pos <= 7 ? 5 : 8, slots);
				applyValue(nextStr, false);
			}
		};

		const handleBackspace = () => {
			if (
				input.value.length > 0 &&
				input.selectionStart === 0 &&
				input.selectionEnd === input.value.length
			) {
				if (kind === "date") {
					if (end === "from") {
						state.from = null;
						state.fromTimeCustomized = false;
					} else {
						state.to = null;
						state.toTimeCustomized = false;
						state.toLockedToNow = true;
						state.activeTimeEnd = "from";
					}
					render();
					emitChange();
				} else {
					const def = end === "from" ? "00:00" : "23:59";
					input.value = def;
					selectMaskSlot(input, 0, slots);
					applyValue(def, false);
				}
				return;
			}
			if (input.value.length !== endPos) return;
			const prev = prevMaskSlot(input.selectionStart ?? endPos, slots);
			selectMaskSlot(input, prev, slots);
		};

		input.addEventListener("pointerdown", (event) => {
			if (event.pointerType === "touch") {
				if (state.armedTouchInput !== fieldId) {
					event.preventDefault();
					state.armedTouchInput = fieldId;
					state.activeTimeEnd = end;
					state.mobileSurface = surface;
					refreshNonEndpointSections();
					return;
				}
			} else {
				state.armedTouchInput = null;
			}
		});

		input.addEventListener("focus", () => {
			const changed =
				state.activeTimeEnd !== end || state.mobileSurface !== surface;
			state.activeTimeEnd = end;
			state.mobileSurface = surface;
			if (changed) refreshNonEndpointSections();
			if (input.value.length === endPos) {
				requestAnimationFrame(() => {
					if (document.activeElement !== input) return;
					if (input.selectionStart === input.selectionEnd) {
						selectMaskSlot(input, input.selectionStart ?? slots[0], slots);
					}
				});
			}
		});

		input.addEventListener("mouseup", () => {
			if (input.value.length !== endPos) return;
			// Preserve intentional multi-char drag selections (e.g. copy); snap collapsed clicks to 1 digit.
			if (input.selectionStart === input.selectionEnd) {
				selectMaskSlot(input, input.selectionStart ?? slots[0], slots);
			}
		});

		input.addEventListener("keydown", (event) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			if (event.key === "Tab") return;

			if (/^\d$/.test(event.key)) {
				event.preventDefault();
				handleDigit(event.key);
				return;
			}
			if (event.key === "Backspace") {
				event.preventDefault();
				handleBackspace();
				return;
			}
			if (event.key === "Delete") {
				event.preventDefault();
				if (input.value.length === endPos) {
					selectMaskSlot(input, input.selectionStart ?? slots[0], slots);
				}
				return;
			}
			if (event.key === "ArrowLeft") {
				event.preventDefault();
				if (input.value.length === endPos) {
					const prev = prevMaskSlot(input.selectionStart ?? endPos, slots);
					selectMaskSlot(input, prev, slots);
				}
				return;
			}
			if (event.key === "ArrowRight") {
				event.preventDefault();
				if (input.value.length === endPos) {
					const next = nextMaskSlot(input.selectionStart ?? 0, slots);
					selectMaskSlot(input, next, slots);
				}
				return;
			}
			if (event.key === "ArrowUp" || event.key === "ArrowDown") {
				event.preventDefault();
				handleNudge(event.key === "ArrowUp" ? 1 : -1);
				return;
			}
			if (event.key === "Home") {
				event.preventDefault();
				if (input.value.length === endPos) selectMaskSlot(input, slots[0], slots);
				return;
			}
			if (event.key === "End") {
				event.preventDefault();
				if (input.value.length === endPos) {
					selectMaskSlot(input, slots[slots.length - 1], slots);
				}
				return;
			}
			if (event.key === "Enter") {
				event.preventDefault();
				if (input.value.length === endPos) {
					applyValue(input.value, true);
				}
				return;
			}
			if (event.key === "Escape") {
				event.stopPropagation();
				input.value = input.dataset.formatted ?? "";
				input.blur();
				return;
			}
			// Ignore all non-digit printable keys so separators and mask structure stay pristine.
			if (event.key.length === 1) {
				event.preventDefault();
			}
		});

		// Mobile/Android IME support where `keydown` may report `Unidentified`.
		input.addEventListener("beforeinput", (event) => {
			if (event.inputType === "insertText" && typeof event.data === "string") {
				event.preventDefault();
				for (const ch of event.data) {
					if (/^\d$/.test(ch)) handleDigit(ch);
				}
			} else if (event.inputType === "deleteContentBackward") {
				event.preventDefault();
				handleBackspace();
			} else if (
				event.inputType === "deleteContentForward" ||
				event.inputType === "insertLineBreak"
			) {
				event.preventDefault();
			}
		});

		// Support pasting flexible dates/times (e.g. `20.12.2026`, `2026-12-20 14:20`, `1420`, `9:30`).
		input.addEventListener("paste", (event) => {
			const text = event.clipboardData?.getData("text") ?? "";
			event.preventDefault();
			if (kind === "date") {
				const parsed = parseFlexibleDate(text, state.viewYear);
				if (!parsed || parsed.empty) return;
				const str = `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
				input.value = str;
				applyValue(str, true, parsed.time ?? null);
				selectMaskSlot(input, endPos, slots);
			} else {
				const parsed = parseFlexibleTime(text);
				if (!parsed || parsed.empty) return;
				const str = `${pad2(parsed.hh)}:${pad2(parsed.mm)}`;
				input.value = str;
				applyValue(str, true);
				selectMaskSlot(input, endPos, slots);
			}
		});

		// Defensive clamp if any browser autofill or IME mutates `input.value` directly.
		input.addEventListener("input", () => {
			const expected = input.dataset.formatted ?? "";
			const digits = input.value.replace(/\D/g, "");
			if (digits.length === slots.length) {
				const rebuilt =
					kind === "date"
						? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`
						: `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
				if (applyValue(rebuilt, false)) {
					input.value = rebuilt;
					selectMaskSlot(input, endPos, slots);
					return;
				}
			}
			input.value = expected;
		});

		input.addEventListener("blur", () => {
			if (state.armedTouchInput === fieldId) state.armedTouchInput = null;
			// Commit normalized order if left temporarily inverted, else sync formatted text.
			if (input.value.length === endPos && input.value !== (input.dataset.formatted ?? "")) {
				if (!applyValue(input.value, true)) {
					input.value = input.dataset.formatted ?? "";
				}
			}
		});
	}

	function buildEndpointsSection() {
		const wrap = node("div", "tp-endpoints");

		// From row
		const fromRow = node(
			"div",
			`tp-endpoint-row${state.activeTimeEnd === "from" ? " is-active-end" : ""}`,
		);
		const fromLabel = node("span", "tp-end-label", "From");
		const fromDate = node("input", "tp-input tp-date-input");
		fromDate.type = "text";
		fromDate.name = "timespan-from-date";
		fromDate.placeholder = "YYYY-MM-DD";
		fromDate.autocomplete = "off";
		fromDate.spellcheck = false;
		fromDate.setAttribute("aria-label", "From date");
		fromDate.value = formatDateInput(state.from);
		fromDate.dataset.formatted = fromDate.value;
		wireMaskedEndpointInput(fromDate, {
			fieldId: "from-date",
			surface: "calendar",
			end: "from",
			kind: "date",
		});

		const fromTime = node(
			"input",
			`tp-input tp-time-input${state.from && !state.fromTimeCustomized ? " is-default-time" : ""}`,
		);
		fromTime.type = "text";
		fromTime.name = "timespan-from-time";
		fromTime.placeholder = "00:00";
		fromTime.autocomplete = "off";
		fromTime.spellcheck = false;
		fromTime.setAttribute("aria-label", "From time");
		fromTime.value = state.from ? formatTimeInput(state.from) : "";
		fromTime.dataset.formatted = fromTime.value;
		wireMaskedEndpointInput(fromTime, {
			fieldId: "from-time",
			surface: "time",
			end: "from",
			kind: "time",
		});

		const fromClear = node("button", "tp-mini-clear", "×");
		fromClear.type = "button";
		fromClear.title = "Clear start";
		fromClear.setAttribute("aria-label", "Clear start");
		fromClear.hidden = !state.from;
		fromClear.onclick = () => {
			state.from = null;
			state.fromTimeCustomized = false;
			render();
			emitChange();
		};

		fromRow.append(fromLabel, fromDate, fromTime, fromClear);
		wrap.append(fromRow);

		// To row (with lock-to-Now toggle)
		const toRow = node(
			"div",
			`tp-endpoint-row${!state.toLockedToNow && state.activeTimeEnd === "to" ? " is-active-end" : ""}${state.toLockedToNow ? " is-locked-now" : ""}`,
		);
		const toLabel = node("span", "tp-end-label", "To");

		if (state.toLockedToNow) {
			const nowReadout = node("button", "tp-now-pill");
			nowReadout.type = "button";
			nowReadout.title = "Locked to Now (live) — click to pick a custom end date/time";
			nowReadout.append(
				node("span", "tp-live-dot"),
				node("span", "", "Now (live)"),
			);
			nowReadout.onclick = () => unlockTo(false);

			const lockBtn = node("button", "tp-lock-btn is-locked");
			lockBtn.type = "button";
			lockBtn.setAttribute("aria-pressed", "true");
			lockBtn.title = "Unlock To to set a custom end date & time";
			lockBtn.append(createLockSvg(true), node("span", "", "Now"));
			lockBtn.onclick = () => unlockTo(false);

			toRow.append(toLabel, nowReadout, lockBtn);
		} else {
			const toDate = node("input", "tp-input tp-date-input");
			toDate.type = "text";
			toDate.name = "timespan-to-date";
			toDate.placeholder = "YYYY-MM-DD";
			toDate.autocomplete = "off";
			toDate.spellcheck = false;
			toDate.setAttribute("aria-label", "To date");
			toDate.value = formatDateInput(state.to);
			toDate.dataset.formatted = toDate.value;
			wireMaskedEndpointInput(toDate, {
				fieldId: "to-date",
				surface: "calendar",
				end: "to",
				kind: "date",
			});

			const toTime = node(
				"input",
				`tp-input tp-time-input${state.to && !state.toTimeCustomized ? " is-default-time" : ""}`,
			);
			toTime.type = "text";
			toTime.name = "timespan-to-time";
			toTime.placeholder = "23:59";
			toTime.autocomplete = "off";
			toTime.spellcheck = false;
			toTime.setAttribute("aria-label", "To time");
			toTime.value = state.to ? formatTimeInput(state.to) : "";
			toTime.dataset.formatted = toTime.value;
			wireMaskedEndpointInput(toTime, {
				fieldId: "to-time",
				surface: "time",
				end: "to",
				kind: "time",
			});

			const lockBtn = node("button", "tp-lock-btn");
			lockBtn.type = "button";
			lockBtn.setAttribute("aria-pressed", "false");
			lockBtn.title = "Lock To back to Now (live)";
			lockBtn.append(createLockSvg(false), node("span", "", "Now"));
			lockBtn.onclick = () => lockToNow();

			toRow.append(toLabel, toDate, toTime, lockBtn);
		}
		wrap.append(toRow);

		return wrap;
	}

	function buildCalendarPane() {
		const pane = node("div", "tp-calendar-pane");
		const now = nowLocal();
		const sNow = daySerial(now.y, now.m, now.d);

		// Navigation header: ‹  [December 2026 ▾]  ●  ›
		const nav = node("div", "tp-cal-nav");
		const prevBtn = node("button", "tp-nav-btn", "‹");
		prevBtn.type = "button";
		prevBtn.setAttribute(
			"aria-label",
			state.monthPickerOpen ? "Previous year" : "Previous month",
		);
		prevBtn.onclick = () => {
			if (state.monthPickerOpen) {
				state.viewYear--;
			} else if (state.viewMonth === 1) {
				state.viewYear--;
				state.viewMonth = 12;
			} else {
				state.viewMonth--;
			}
			render();
		};

		const monthToggle = node(
			"button",
			"tp-month-toggle",
			state.monthPickerOpen
				? `${state.viewYear} ▴`
				: `${MONTH_NAMES[state.viewMonth - 1]} ${state.viewYear} ▾`,
		);
		monthToggle.type = "button";
		monthToggle.setAttribute("aria-expanded", String(state.monthPickerOpen));
		monthToggle.onclick = () => {
			state.monthPickerOpen = !state.monthPickerOpen;
			render();
		};

		const navRight = node("div", "tp-nav-right");
		const isCurrentMonth =
			state.viewYear === now.y && state.viewMonth === now.m;
		const jumpCurrentBtn = node("button", "tp-nav-btn tp-jump-dot", "●");
		jumpCurrentBtn.type = "button";
		jumpCurrentBtn.title = "Jump view to current month";
		jumpCurrentBtn.setAttribute("aria-label", "Jump to current month");
		jumpCurrentBtn.disabled = isCurrentMonth && !state.monthPickerOpen;
		jumpCurrentBtn.onclick = () => {
			state.viewYear = now.y;
			state.viewMonth = now.m;
			state.monthPickerOpen = false;
			render();
		};

		const nextBtn = node("button", "tp-nav-btn", "›");
		nextBtn.type = "button";
		nextBtn.setAttribute(
			"aria-label",
			state.monthPickerOpen ? "Next year" : "Next month",
		);
		nextBtn.onclick = () => {
			if (state.monthPickerOpen) {
				state.viewYear++;
			} else if (state.viewMonth === 12) {
				state.viewYear++;
				state.viewMonth = 1;
			} else {
				state.viewMonth++;
			}
			render();
		};

		navRight.append(jumpCurrentBtn, nextBtn);
		nav.append(prevBtn, monthToggle, navRight);
		pane.append(nav);

		// Optional 3×4 Month switcher view
		if (state.monthPickerOpen) {
			const grid = node("div", "tp-month-grid");
			for (let m = 1; m <= 12; m++) {
				const btn = node("button", "tp-month-cell");
				btn.type = "button";
				const mk = monthKey(state.viewYear, m);
				const matchCount = state.activity.matchIdx.months.get(mk) ?? 0;
				const allCount = state.activity.allIdx.months.get(mk) ?? 0;
				if (state.viewYear === now.y && m === now.m) {
					btn.classList.add("is-current-month");
				}
				if (m === state.viewMonth) btn.classList.add("is-selected");
				btn.append(node("span", "", MONTH_SHORT[m - 1]));
				if (matchCount > 0 || allCount > 0) {
					btn.append(
						node(
							"span",
							`tp-dot ${matchCount > 0 ? "is-match" : "is-muted"}`,
						),
					);
				}
				btn.onclick = () => {
					state.viewMonth = m;
					state.monthPickerOpen = false;
					render();
				};
				grid.append(btn);
			}
			pane.append(grid);
			return pane;
		}

		// Compute highlighted span bounds in daySerial space.
		const sFrom = state.from
			? daySerial(state.from.y, state.from.m, state.from.d)
			: null;
		const sTo = state.toLockedToNow
			? sFrom !== null
				? Math.max(sFrom, sNow)
				: null
			: state.to
				? daySerial(state.to.y, state.to.m, state.to.d)
				: null;

		const grid = node("div", "tp-cal-grid");

		// Column header row: Wk | Mo Tu We Th Fr Sa Su
		grid.append(node("span", "tp-wk-head", "Wk"));
		for (const wd of WEEKDAYS) {
			grid.append(node("span", "tp-day-head", wd));
		}

		// Day & Week rows
		const rows = buildMonthRows(state.viewYear, state.viewMonth);
		for (const row of rows) {
			const sMon = daySerial(row.mon.y, row.mon.m, row.mon.d);
			const sSun = daySerial(row.sun.y, row.sun.m, row.sun.d);
			const isCurrentWeek = sMon <= sNow && sNow <= sSun;
			const weekFullySelected =
				sFrom !== null &&
				sTo !== null &&
				sFrom <= sMon &&
				((state.toLockedToNow && isCurrentWeek) || sTo >= sSun);

			const wkBtn = node(
				"button",
				`tp-wk-btn${isCurrentWeek ? " is-current-week" : ""}${weekFullySelected ? " is-week-selected" : ""}`,
				`W${pad2(row.week)}`,
			);
			wkBtn.type = "button";
			wkBtn.title = `Select week ${row.week} (${MONTH_SHORT[row.mon.m - 1]} ${row.mon.d} – ${MONTH_SHORT[row.sun.m - 1]} ${row.sun.d})`;
			wkBtn.dataset.wkMon = `${row.mon.y}-${row.mon.m}-${row.mon.d}`;
			wkBtn.dataset.wkSun = `${row.sun.y}-${row.sun.m}-${row.sun.d}`;
			grid.append(wkBtn);

			for (const cell of row.days) {
				const sCell = daySerial(cell.y, cell.m, cell.d);
				const dk = dateKey(cell.y, cell.m, cell.d);
				const matchCount = state.activity.matchIdx.days.get(dk) ?? 0;
				const allCount = state.activity.allIdx.days.get(dk) ?? 0;

				const classes = ["tp-day-btn"];
				if (!cell.inMonth) classes.push("is-outside");
				if (sCell === sNow) classes.push("is-today");
				if (sFrom !== null && sTo !== null) {
					if (sCell === sFrom && sCell === sTo) {
						classes.push("is-range-single");
					} else if (sCell === sFrom) {
						classes.push("is-range-start");
					} else if (sCell === sTo) {
						classes.push(
							state.toLockedToNow ? "is-range-live-end" : "is-range-end",
						);
					} else if (sCell > sFrom && sCell < sTo) {
						classes.push("is-in-range");
					}
				} else if (sTo !== null && sFrom === null) {
					if (sCell === sTo) classes.push("is-range-end");
					else if (sCell < sTo) classes.push("is-in-range");
				}

				const dayBtn = node("button", classes.join(" "));
				dayBtn.type = "button";
				dayBtn.dataset.day = `${cell.y}-${cell.m}-${cell.d}`;
				dayBtn.setAttribute(
					"aria-label",
					`${MONTH_NAMES[cell.m - 1]} ${cell.d}, ${cell.y}${allCount ? ` (${allCount} notes)` : ""}`,
				);
				dayBtn.append(node("span", "tp-day-num", String(cell.d)));
				if (matchCount > 0 || allCount > 0) {
					dayBtn.append(
						node(
							"span",
							`tp-dot ${matchCount > 0 ? "is-match" : "is-muted"}`,
						),
					);
				}
				grid.append(dayBtn);
			}
		}

		// Unified pointer handling: clean tap vs drag-to-paint across days or weeks.
		const parseTriple = (str) => {
			if (!str) return null;
			const [y, m, d] = str.split("-").map(Number);
			return { y, m, d };
		};

		const onPointerMove = (event) => {
			if (!drag || event.pointerId !== drag.pointerId) return;
			const dist = Math.hypot(
				event.clientX - drag.startX,
				event.clientY - drag.startY,
			);
			const hit = document.elementFromPoint(event.clientX, event.clientY);
			if (drag.kind === "day") {
				const dayBtn = hit?.closest(".tp-day-btn");
				const cur = dayBtn ? parseTriple(dayBtn.dataset.day) : drag.last;
				if (!cur) return;
				const changedCell =
					cur.y !== drag.last.y ||
					cur.m !== drag.last.m ||
					cur.d !== drag.last.d;
				// Treat either moving to another cell OR a deliberate >=6px drag within one day as a drag selection.
				if (!changedCell && (drag.moved || dist < 6)) return;
				drag.last = cur;
				drag.moved = true;
				applyDragSpan(drag.start, cur);
			} else if (drag.kind === "week") {
				const wkBtn = hit?.closest(".tp-wk-btn");
				if (!wkBtn) return;
				const mon = parseTriple(wkBtn.dataset.wkMon);
				const sun = parseTriple(wkBtn.dataset.wkSun);
				if (!mon || !sun) return;
				if (
					mon.y === drag.startMon.y &&
					mon.m === drag.startMon.m &&
					mon.d === drag.startMon.d &&
					!drag.moved
				) {
					return;
				}
				drag.moved = true;
				const lo =
					daySerial(drag.startMon.y, drag.startMon.m, drag.startMon.d) <=
					daySerial(mon.y, mon.m, mon.d)
						? drag.startMon
						: mon;
				const hi =
					daySerial(drag.startSun.y, drag.startSun.m, drag.startSun.d) >=
					daySerial(sun.y, sun.m, sun.d)
						? drag.startSun
						: sun;
				applyDragSpan(lo, hi);
			}
		};

		const onPointerUp = (event) => {
			if (!drag || event.pointerId !== drag.pointerId) return;
			const finished = drag;
			cancelDrag(false);
			if (finished.moved) {
				render();
				emitChange();
			} else if (finished.kind === "day") {
				handleDayTap(finished.start.y, finished.start.m, finished.start.d);
			} else if (finished.kind === "week") {
				handleWeekTap(finished.startMon, finished.startSun);
			}
		};

		const onPointerCancel = (event) => {
			if (!drag || event.pointerId !== drag.pointerId) return;
			cancelDrag(true);
		};

		grid.addEventListener("pointerdown", (event) => {
			// Ignore secondary mouse buttons and ignore concurrent touches while a drag is active.
			if (drag || (event.pointerType === "mouse" && event.button !== 0)) return;
			const target = event.target instanceof Element ? event.target : null;
			const dayBtn = target?.closest(".tp-day-btn");
			const wkBtn = target?.closest(".tp-wk-btn");
			if (!dayBtn && !wkBtn) return;
			// Prevent text selection while preserving clean touch taps.
			event.preventDefault();
			const snapshot = {
				from: state.from ? { ...state.from } : null,
				to: state.to ? { ...state.to } : null,
				toLockedToNow: state.toLockedToNow,
				fromTimeCustomized: state.fromTimeCustomized,
				toTimeCustomized: state.toTimeCustomized,
			};
			if (dayBtn) {
				const start = parseTriple(dayBtn.dataset.day);
				drag = {
					kind: "day",
					pointerId: event.pointerId,
					start,
					last: start,
					startX: event.clientX,
					startY: event.clientY,
					moved: false,
					snapshot,
				};
			} else if (wkBtn) {
				const mon = parseTriple(wkBtn.dataset.wkMon);
				const sun = parseTriple(wkBtn.dataset.wkSun);
				drag = {
					kind: "week",
					pointerId: event.pointerId,
					startMon: mon,
					startSun: sun,
					startX: event.clientX,
					startY: event.clientY,
					moved: false,
					snapshot,
				};
			}
			window.addEventListener("pointermove", onPointerMove);
			window.addEventListener("pointerup", onPointerUp);
			window.addEventListener("pointercancel", onPointerCancel);
			cleanupDragListeners = () => {
				window.removeEventListener("pointermove", onPointerMove);
				window.removeEventListener("pointerup", onPointerUp);
				window.removeEventListener("pointercancel", onPointerCancel);
			};
		});

		grid.addEventListener("click", (event) => {
			// Pointer interactions are handled via pointerdown/pointerup; support keyboard Enter/Space here.
			if (event.detail !== 0) return;
			const target = event.target instanceof Element ? event.target : null;
			const dayBtn = target?.closest(".tp-day-btn");
			if (dayBtn) {
				const day = parseTriple(dayBtn.dataset.day);
				if (day) handleDayTap(day.y, day.m, day.d);
				return;
			}
			const wkBtn = target?.closest(".tp-wk-btn");
			if (wkBtn) {
				const mon = parseTriple(wkBtn.dataset.wkMon);
				const sun = parseTriple(wkBtn.dataset.wkSun);
				if (mon && sun) handleWeekTap(mon, sun);
			}
		});

		pane.append(grid);
		return pane;
	}

	function buildTimePane() {
		const pane = node("div", "tp-time-pane");
		const end = state.toLockedToNow ? "from" : state.activeTimeEnd;
		const activeDt = end === "from" ? state.from : state.to;
		const fallbackDate = activeDt ?? (end === "from" ? state.to : state.from) ?? nowLocal();
		const selectedHour = activeDt ? activeDt.hh : end === "from" ? 0 : 23;
		const selectedMin = activeDt ? activeDt.mm : end === "from" ? 0 : 59;

		// Header: switch between From time & To time (or back to Calendar on mobile)
		const head = node("div", "tp-time-head");
		const switcher = node("div", "tp-time-switch");
		const fromTab = node(
			"button",
			`tp-time-tab${end === "from" ? " is-active" : ""}`,
			`From ${state.from ? formatTimeInput(state.from) : "00:00"}`,
		);
		fromTab.type = "button";
		fromTab.onclick = () => {
			state.activeTimeEnd = "from";
			render();
		};
		const toTab = node(
			"button",
			`tp-time-tab${end === "to" && !state.toLockedToNow ? " is-active" : ""}`,
			state.toLockedToNow
				? "To · Now"
				: `To ${state.to ? formatTimeInput(state.to) : "23:59"}`,
		);
		toTab.type = "button";
		toTab.onclick = () => {
			if (state.toLockedToNow) {
				unlockTo(true);
			} else {
				state.activeTimeEnd = "to";
				render();
			}
		};
		switcher.append(fromTab, toTab);

		const backCalBtn = node("button", "tp-mobile-back-cal", "← Calendar");
		backCalBtn.type = "button";
		backCalBtn.onclick = () => {
			state.mobileSurface = "calendar";
			render();
		};
		head.append(switcher, backCalBtn);
		pane.append(head);

		// Highlight same-day hour span when both endpoints fall on the same date.
		const sameDaySpan =
			state.from &&
			!state.toLockedToNow &&
			state.to &&
			sameDay(state.from, state.to);

		const gridsWrap = node("div", "tp-time-grids");

		// 6×4 Hour grid (grouped naturally by 6h day bands)
		const hourGrid = node("div", "tp-hour-grid");
		for (let h = 0; h < 24; h++) {
			const hk = hourKey(fallbackDate.y, fallbackDate.m, fallbackDate.d, h);
			const matchCount = state.activity.matchIdx.hours.get(hk) ?? 0;
			const allCount = state.activity.allIdx.hours.get(hk) ?? 0;

			const classes = ["tp-time-cell"];
			if (activeDt && h === selectedHour) classes.push("is-selected");
			else if (
				sameDaySpan &&
				h >= state.from.hh &&
				h <= state.to.hh
			) {
				classes.push("is-in-range");
			}

			const btn = node("button", classes.join(" "));
			btn.type = "button";
			btn.append(node("span", "", pad2(h)));
			if (matchCount > 0 || allCount > 0) {
				btn.append(
					node("span", `tp-dot ${matchCount > 0 ? "is-match" : "is-muted"}`),
				);
			}
			btn.onclick = () => setEndpointHour(end, h);
			hourGrid.append(btn);
		}

		// 5-minute grid + exact ±1m fine stepper
		const minCol = node("div", "tp-min-col");
		const minGrid = node("div", "tp-min-grid");
		for (const mm of FIVE_MINUTES) {
			const btn = node(
				"button",
				`tp-time-cell tp-min-cell${activeDt && selectedMin === mm ? " is-selected" : ""}`,
				`:${pad2(mm)}`,
			);
			btn.type = "button";
			btn.onclick = () => setEndpointMinute(end, mm);
			minGrid.append(btn);
		}

		const fineRow = node("div", "tp-fine-row");
		const minusBtn = node("button", "tp-fine-btn", "−1m");
		minusBtn.type = "button";
		minusBtn.setAttribute("aria-label", "Subtract one minute");
		minusBtn.onclick = () => nudgeEndpointMinute(end, -1);

		const readout = node(
			"span",
			"tp-fine-readout",
			`${pad2(selectedHour)}:${pad2(selectedMin)}`,
		);

		const plusBtn = node("button", "tp-fine-btn", "+1m");
		plusBtn.type = "button";
		plusBtn.setAttribute("aria-label", "Add one minute");
		plusBtn.onclick = () => nudgeEndpointMinute(end, 1);

		fineRow.append(minusBtn, readout, plusBtn);
		minCol.append(minGrid, fineRow);

		gridsWrap.append(hourGrid, minCol);
		pane.append(gridsWrap);
		return pane;
	}

	function buildFooterHintText() {
		if (
			state.mobileSurface === "time" &&
			matchMedia("(max-width: 700px)").matches
		) {
			return "Tap hour & minute · Or tap an active field again to type directly";
		}
		return state.toLockedToNow
			? "Tap day/week for From → Now · Tap again or drag for a single day / custom span"
			: "Tap a day to move closer end · Tap an end again or drag for a single day / span";
	}

	/**
	 * Refresh header badge, calendar, time grid, active-row styling, and footer
	 * WITHOUT touching `.tp-endpoints`, keeping any focused `<input>` and caret intact.
	 */
	function refreshNonEndpointSections() {
		const card = container.querySelector(".tp-card");
		if (!card) {
			render();
			return;
		}
		card.classList.toggle("surface-calendar", state.mobileSurface === "calendar");
		card.classList.toggle("surface-time", state.mobileSurface === "time");

		const badge = card.querySelector(".tp-count-badge");
		if (badge) badge.textContent = buildCountSummary();

		const actions = card.querySelector(".tp-header-actions");
		if (actions) {
			const hasSpan = Boolean(state.from || (!state.toLockedToNow && state.to));
			const existingReset = actions.querySelector(".tp-reset-btn");
			if (hasSpan && !existingReset) {
				const resetBtn = node("button", "tool-btn tp-reset-btn", "Reset");
				resetBtn.type = "button";
				resetBtn.title = "Clear timespan filter";
				resetBtn.onclick = clearTimespan;
				actions.prepend(resetBtn);
			} else if (!hasSpan && existingReset) {
				existingReset.remove();
			}
		}

		const rows = card.querySelectorAll(".tp-endpoint-row");
		if (rows[0]) {
			rows[0].classList.toggle("is-active-end", state.activeTimeEnd === "from");
		}
		if (rows[1]) {
			rows[1].classList.toggle(
				"is-active-end",
				!state.toLockedToNow && state.activeTimeEnd === "to",
			);
		}

		const oldCal = card.querySelector(".tp-calendar-pane");
		if (oldCal) oldCal.replaceWith(buildCalendarPane());
		const oldTime = card.querySelector(".tp-time-pane");
		if (oldTime) oldTime.replaceWith(buildTimePane());
		const foot = card.querySelector(".tp-footer-hint");
		if (foot) foot.textContent = buildFooterHintText();
	}

	function render() {
		state.armedTouchInput = null;
		container.hidden = !state.open;
		if (!state.open) return;

		const card = node(
			"div",
			`tp-card surface-${state.mobileSurface}`,
		);

		// Header: Title + live matching/total range counter + Reset + Close
		const header = node("div", "tp-header");
		const titleGroup = node("div", "tp-header-left");
		titleGroup.append(
			node("span", "tp-title", "Timespan"),
			node("span", "tp-count-badge", buildCountSummary()),
		);

		const headerActions = node("div", "tp-header-actions");
		const hasSpan = Boolean(state.from || (!state.toLockedToNow && state.to));
		if (hasSpan) {
			const clearBtn = node("button", "tool-btn tp-reset-btn", "Reset");
			clearBtn.type = "button";
			clearBtn.title = "Clear timespan filter";
			clearBtn.onclick = clearTimespan;
			headerActions.append(clearBtn);
		}
		const closeBtn = node("button", "tool-btn tp-close-btn", "×");
		closeBtn.type = "button";
		closeBtn.setAttribute("aria-label", "Close timespan filter");
		closeBtn.onclick = () => setOpen(false);
		headerActions.append(closeBtn);
		header.append(titleGroup, headerActions);

		// Body: Left = Calendar, Right = Endpoints + Tactile Time Picker
		const body = node("div", "tp-body");
		const calPane = buildCalendarPane();
		const rightCol = node("div", "tp-right-col");
		rightCol.append(buildEndpointsSection(), buildTimePane());
		body.append(calPane, rightCol);

		const foot = node("div", "tp-footer-hint", buildFooterHintText());

		card.append(header, body, foot);
		container.replaceChildren(card);
	}

	function setOpen(open) {
		const next = Boolean(open);
		if (state.open === next) return;
		if (!next) cancelDrag(true);
		state.open = next;
		state.monthPickerOpen = false;
		state.mobileSurface = "calendar";
		state.armedTouchInput = null;
		if (next) {
			const anchor = state.from ?? state.to ?? nowLocal();
			state.viewYear = anchor.y;
			state.viewMonth = anchor.m;
			render();
		} else {
			container.hidden = true;
			container.replaceChildren();
			onClose?.();
		}
	}

	return {
		isOpen: () => state.open,
		setOpen,
		toggle: () => setOpen(!state.open),
		syncFromExternal,
		setActivity,
	};
}
