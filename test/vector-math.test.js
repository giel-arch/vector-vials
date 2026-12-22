import assert from "node:assert/strict";
import { test } from "node:test";
import {
    combine,
    cosine,
    dot,
    magnitude,
    normalize,
} from "../vector-math.js";

test("dot multiplies matching components", () => {
    assert.equal(dot([1, 2, 3], [4, -5, 6]), 12);
});

test("dot rejects mismatched dimensions", () => {
    assert.throws(() => dot([1, 2], [1]), RangeError);
});

test("magnitude and normalize produce a unit vector", () => {
    assert.equal(magnitude([3, 4]), 5);
    const unit = normalize([3, 4]);
    assert.deepEqual(unit, [0.6, 0.8]);
    assert.ok(Math.abs(magnitude(unit) - 1) < 1e-12);
});

test("normalize returns null for a zero vector", () => {
    assert.equal(normalize([0, 0, 0]), null);
});

test("cosine is 1 for parallel vectors and 0 for orthogonal ones", () => {
    assert.ok(Math.abs(cosine([2, 0], [5, 0]) - 1) < 1e-12);
    assert.equal(cosine([1, 0], [0, 1]), 0);
    assert.equal(cosine([0, 0], [1, 1]), 0);
});

test("combine computes a − b + c", () => {
    assert.deepEqual(combine([5, 2, 3], [1, 1, 1], [4, 3, 0]), [8, 4, 2]);
});

test("combine rejects mismatched dimensions", () => {
    assert.throws(() => combine([1, 2], [1, 2], [1]), RangeError);
});
