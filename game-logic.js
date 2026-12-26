import { MAX_GUESSES, PUZZLES } from "./puzzles.js";

export function hashDate(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

export function pickDaily(dateKey, puzzles = PUZZLES) {
    return puzzles[hashDate(dateKey) % puzzles.length];
}

export function utcDateKey(date = new Date()) {
    return date.toISOString().slice(0, 10);
}

export function msUntilNextUtcMidnight(date = new Date()) {
    const nextMidnight = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() + 1,
    );
    return nextMidnight - date.getTime();
}

export function cleanWord(value) {
    return String(value ?? "")
        .trim()
        .replace(/\s+/g, " ");
}

export function formatPercent(score) {
    return `${(score * 100).toFixed(1)}%`;
}

export function gradeFor(score, threshold) {
    if (score >= threshold) return { label: "Stable!", tone: "win" };
    const ratio = score / threshold;
    if (ratio >= 0.75) return { label: "Simmering", tone: "hot" };
    if (ratio >= 0.5) return { label: "Warming", tone: "warm" };
    return { label: "Cold", tone: "cold" };
}

export function validateGuess(word, state) {
    if (!word) return "Type a word or phrase to brew.";
    if (word.length > 40) return "Keep it to 40 characters or fewer.";
    if (!/^[\p{L}\p{N}][\p{L}\p{N}' -]*$/u.test(word)) {
        return "Use letters, numbers, spaces, hyphens or apostrophes.";
    }
    const lower = word.toLowerCase();
    if (
        [state.puzzle.a, state.puzzle.b, state.puzzle.c].some(
            (item) => item.toLowerCase() === lower,
        )
    ) {
        return `“${word}” is already steeping in the formula.`;
    }
    if (state.guesses.some((guess) => guess.word.toLowerCase() === lower)) {
        return `You already brewed “${word}”. Try another word.`;
    }
    return "";
}

export function resolveStatus(guesses, puzzle) {
    if (guesses.some((entry) => entry.score >= puzzle.threshold)) return "won";
    if (guesses.length >= MAX_GUESSES) return "lost";
    return "playing";
}
