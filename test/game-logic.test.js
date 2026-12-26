import assert from "node:assert/strict";
import { test } from "node:test";
import {
    cleanWord,
    formatPercent,
    gradeFor,
    hashDate,
    msUntilNextUtcMidnight,
    pickDaily,
    resolveStatus,
    utcDateKey,
    validateGuess,
} from "../game-logic.js";
import { MAX_GUESSES, MODEL, PUZZLES } from "../puzzles.js";

const puzzle = {
    id: "king-man-woman",
    a: "king",
    b: "man",
    c: "woman",
    answer: "queen",
    threshold: 0.6,
};

test("puzzle pool is unique and well formed", () => {
    assert.ok(PUZZLES.length >= 20);
    assert.equal(new Set(PUZZLES.map((item) => item.id)).size, PUZZLES.length);
    for (const item of PUZZLES) {
        for (const field of ["id", "a", "b", "c", "answer"]) {
            assert.equal(typeof item[field], "string");
            assert.ok(item[field].trim().length > 0);
        }
        assert.ok(item.threshold > 0.2 && item.threshold < 0.9);
        assert.equal(
            [item.a, item.b, item.c]
                .map((word) => word.toLowerCase())
                .includes(item.answer.toLowerCase()),
            false,
        );
    }
});

test("default embedding model is the free small embedding model", () => {
    assert.equal(MODEL, "openai/text-embedding-3-small");
    assert.equal(MAX_GUESSES, 5);
});

test("hashDate is stable and pickDaily is deterministic", () => {
    assert.equal(hashDate("2026-12-22"), 1176776296);
    assert.equal(pickDaily("2026-12-22"), pickDaily("2026-12-22"));
    assert.ok(PUZZLES.includes(pickDaily("2026-12-22")));
});

test("utcDateKey and msUntilNextUtcMidnight follow the UTC day boundary", () => {
    assert.equal(utcDateKey(new Date("2026-12-26T23:59:59.999Z")), "2026-12-26");
    assert.equal(utcDateKey(new Date("2026-12-27T00:00:00.000Z")), "2026-12-27");
    assert.equal(
        utcDateKey(new Date("2026-12-27T00:30:00+07:00")),
        "2026-12-26",
    );
    assert.equal(
        msUntilNextUtcMidnight(new Date("2026-12-26T23:59:59.500Z")),
        500,
    );
    assert.equal(
        msUntilNextUtcMidnight(new Date("2026-12-26T00:00:00Z")),
        86400000,
    );
    assert.equal(
        msUntilNextUtcMidnight(new Date("2026-12-31T23:59:59Z")),
        1000,
    );
});

test("cleanWord trims and collapses whitespace", () => {
    assert.equal(cleanWord("  red   queen \n"), "red queen");
    assert.equal(cleanWord(null), "");
});

test("formatPercent uses one decimal", () => {
    assert.equal(formatPercent(0.616), "61.6%");
});

test("gradeFor labels the four bands", () => {
    assert.deepEqual(gradeFor(0.6, 0.6), { label: "Stable!", tone: "win" });
    assert.deepEqual(gradeFor(0.5, 0.6), { label: "Simmering", tone: "hot" });
    assert.deepEqual(gradeFor(0.35, 0.6), { label: "Warming", tone: "warm" });
    assert.deepEqual(gradeFor(0.1, 0.6), { label: "Cold", tone: "cold" });
});

test("validateGuess rejects empty, invalid, ingredient and duplicate guesses", () => {
    const state = { puzzle, guesses: [{ word: "leader", score: 0.542 }] };
    assert.match(validateGuess("", state), /Type a word/);
    assert.match(validateGuess("x".repeat(41), state), /40 characters/);
    assert.match(validateGuess("queen!", state), /letters, numbers/);
    assert.match(validateGuess("Woman", state), /already steeping/);
    assert.match(validateGuess("leader", state), /already brewed/);
    assert.equal(validateGuess("Queen", state), "");
    assert.equal(validateGuess("royal leader", state), "");
    assert.equal(validateGuess("o'clock", state), "");
    assert.equal(validateGuess("café", state), "");
});

test("resolveStatus awards a win before the guess limit", () => {
    assert.equal(resolveStatus([], puzzle), "playing");
    assert.equal(
        resolveStatus([{ word: "leader", score: 0.54 }], puzzle),
        "playing",
    );
    assert.equal(
        resolveStatus([{ word: "queen", score: 0.616 }], puzzle),
        "won",
    );
    assert.equal(
        resolveStatus(
            Array.from({ length: MAX_GUESSES }, () => ({
                word: "leader",
                score: 0.54,
            })),
            puzzle,
        ),
        "lost",
    );
});
