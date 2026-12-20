/** Single line within a unified diff hunk. */
interface DiffLine {
	kind: "context" | "add" | "del";
	oldLine: number | null;
	newLine: number | null;
	text: string;
}

/** Contiguous changed region plus surrounding context lines. */
export interface DiffHunk {
	oldStart: number;
	oldCount: number;
	newStart: number;
	newCount: number;
	lines: DiffLine[];
}

/** Result of diffing two revision texts line-by-line. */
export interface LineDiffResult {
	hunks: DiffHunk[];
	additions: number;
	deletions: number;
}

/** Split text into lines without trailing phantom empty entry for empty input. */
function splitLines(text: string): string[] {
	if (!text.length) return [];
	const normalized = text.replace(/\r\n/g, "\n");
	const lines = normalized.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

interface RawEdit {
	kind: "context" | "add" | "del";
	oldLine: number | null;
	newLine: number | null;
	text: string;
}

/**
 * Cap exact O(N*M) LCS work so huge notes still diff instantaneously.
 * Above this matrix area, fall back to trimmed common prefix/suffix replacement.
 */
const MAX_LCS_CELLS = 2_000_000;

/** Compute line-level edit sequence between two trimmed slices. */
function diffSlice(
	oldLines: readonly string[],
	newLines: readonly string[],
	oldOffset: number,
	newOffset: number,
): RawEdit[] {
	const m = oldLines.length;
	const n = newLines.length;
	if (m === 0 && n === 0) return [];
	if (m === 0) {
		return newLines.map((text, index) => ({
			kind: "add",
			oldLine: null,
			newLine: newOffset + index + 1,
			text,
		}));
	}
	if (n === 0) {
		return oldLines.map((text, index) => ({
			kind: "del",
			oldLine: oldOffset + index + 1,
			newLine: null,
			text,
		}));
	}

	// Guard memory/CPU on very large documents with a clean single-block replacement.
	if (m * n > MAX_LCS_CELLS) {
		const edits: RawEdit[] = [];
		for (let i = 0; i < m; i++) {
			edits.push({
				kind: "del",
				oldLine: oldOffset + i + 1,
				newLine: null,
				text: oldLines[i]!,
			});
		}
		for (let j = 0; j < n; j++) {
			edits.push({
				kind: "add",
				oldLine: null,
				newLine: newOffset + j + 1,
				text: newLines[j]!,
			});
		}
		return edits;
	}

	// Build bottom-up LCS length table in a flat Int32Array for low allocation overhead.
	const cols = n + 1;
	const dp = new Int32Array((m + 1) * cols);
	for (let i = m - 1; i >= 0; i--) {
		const rowBase = i * cols;
		const nextRow = (i + 1) * cols;
		const a = oldLines[i];
		for (let j = n - 1; j >= 0; j--) {
			if (a === newLines[j]) {
				dp[rowBase + j] = (dp[nextRow + j + 1] ?? 0) + 1;
			} else {
				const down = dp[nextRow + j] ?? 0;
				const right = dp[rowBase + j + 1] ?? 0;
				dp[rowBase + j] = down >= right ? down : right;
			}
		}
	}

	// Walk the DP table forward to emit deletions before additions on ties.
	const edits: RawEdit[] = [];
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (oldLines[i] === newLines[j]) {
			edits.push({
				kind: "context",
				oldLine: oldOffset + i + 1,
				newLine: newOffset + j + 1,
				text: oldLines[i]!,
			});
			i++;
			j++;
		} else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + j + 1] ?? 0)) {
			edits.push({
				kind: "del",
				oldLine: oldOffset + i + 1,
				newLine: null,
				text: oldLines[i]!,
			});
			i++;
		} else {
			edits.push({
				kind: "add",
				oldLine: null,
				newLine: newOffset + j + 1,
				text: newLines[j]!,
			});
			j++;
		}
	}
	while (i < m) {
		edits.push({
			kind: "del",
			oldLine: oldOffset + i + 1,
			newLine: null,
			text: oldLines[i]!,
		});
		i++;
	}
	while (j < n) {
		edits.push({
			kind: "add",
			oldLine: null,
			newLine: newOffset + j + 1,
			text: newLines[j]!,
		});
		j++;
	}
	return edits;
}

/**
 * Compute unified diff hunks between two note revisions.
 * Shared by both the detached web server and the Pi TUI `/notes` viewer.
 */
export function computeLineDiff(
	before: string,
	after: string,
	contextLines = 3,
): LineDiffResult {
	const oldLines = splitLines(before);
	const newLines = splitLines(after);

	// Trim identical leading and trailing lines before running LCS.
	let prefix = 0;
	const maxPrefix = Math.min(oldLines.length, newLines.length);
	while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) prefix++;

	let suffix = 0;
	const maxSuffix = Math.min(
		oldLines.length - prefix,
		newLines.length - prefix,
	);
	while (
		suffix < maxSuffix &&
		oldLines[oldLines.length - 1 - suffix] ===
			newLines[newLines.length - 1 - suffix]
	) {
		suffix++;
	}

	const middle = diffSlice(
		oldLines.slice(prefix, oldLines.length - suffix),
		newLines.slice(prefix, newLines.length - suffix),
		prefix,
		prefix,
	);

	// Assemble full edit list only when changes exist.
	let additions = 0;
	let deletions = 0;
	for (const edit of middle) {
		if (edit.kind === "add") additions++;
		else if (edit.kind === "del") deletions++;
	}
	if (additions === 0 && deletions === 0) {
		return { hunks: [], additions: 0, deletions: 0 };
	}

	const allEdits: RawEdit[] = [];
	for (let i = 0; i < prefix; i++) {
		allEdits.push({
			kind: "context",
			oldLine: i + 1,
			newLine: i + 1,
			text: oldLines[i]!,
		});
	}
	allEdits.push(...middle);
	const oldSuffixStart = oldLines.length - suffix;
	const newSuffixStart = newLines.length - suffix;
	for (let i = 0; i < suffix; i++) {
		allEdits.push({
			kind: "context",
			oldLine: oldSuffixStart + i + 1,
			newLine: newSuffixStart + i + 1,
			text: oldLines[oldSuffixStart + i]!,
		});
	}

	// Group changed indices into overlapping context windows.
	const changedIndices: number[] = [];
	for (let i = 0; i < allEdits.length; i++) {
		if (allEdits[i]!.kind !== "context") changedIndices.push(i);
	}
	const ranges: Array<[number, number]> = [];
	for (const idx of changedIndices) {
		const start = Math.max(0, idx - contextLines);
		const end = Math.min(allEdits.length - 1, idx + contextLines);
		const prev = ranges.at(-1);
		if (prev && start <= prev[1] + 1) prev[1] = Math.max(prev[1], end);
		else ranges.push([start, end]);
	}

	const hunks: DiffHunk[] = ranges.map(([start, end]) => {
		const lines = allEdits.slice(start, end + 1);
		let oldStart = 0;
		let newStart = 0;
		let oldCount = 0;
		let newCount = 0;
		for (const line of lines) {
			if (line.oldLine !== null) {
				if (oldStart === 0) oldStart = line.oldLine;
				oldCount++;
			}
			if (line.newLine !== null) {
				if (newStart === 0) newStart = line.newLine;
				newCount++;
			}
		}
		return { oldStart, oldCount, newStart, newCount, lines };
	});

	return { hunks, additions, deletions };
}
