export function dot(a, b) {
    if (a.length !== b.length) {
        throw new RangeError("Vectors must have the same length");
    }
    let sum = 0;
    for (let index = 0; index < a.length; index += 1) {
        sum += a[index] * b[index];
    }
    return sum;
}

export function magnitude(vector) {
    return Math.sqrt(dot(vector, vector));
}

export function normalize(vector) {
    const length = magnitude(vector);
    if (!Number.isFinite(length) || length === 0) return null;
    return vector.map((value) => value / length);
}

export function cosine(a, b) {
    const lengthA = magnitude(a);
    const lengthB = magnitude(b);
    if (!lengthA || !lengthB) return 0;
    return dot(a, b) / (lengthA * lengthB);
}

/** The target of the formula "a − b + c". */
export function combine(a, b, c) {
    if (a.length !== b.length || a.length !== c.length) {
        throw new RangeError("Vectors must have the same length");
    }
    return a.map((value, index) => value - b[index] + c[index]);
}
