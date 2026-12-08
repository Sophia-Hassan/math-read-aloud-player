import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStream, splitForPauses, nextSpeed, prevSpeed, SPEED_STEPS } from '../stream-utils.js';

test('accepts a well formed stream', () => {
    const result = validateStream({
        version: '1.0',
        metadata: { title: 'Quadratics', audio: { src: 'a.mp3', duration: 30 } },
        segments: [
            { id: 'p1', type: 'text', start: 0, end: 3.5 },
            { id: 'm1', type: 'math', start: 3.5, end: 6, speech_text: 'x squared' },
        ],
    });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.segments.length, 2);
    assert.equal(result.segments[1].type, 'math');
    assert.equal(result.segments[1].speech_text, 'x squared');
    assert.equal(result.metadata.audio.src, 'a.mp3');
});

test('defaults type to text and speech_text to null', () => {
    const { segments } = validateStream({ segments: [{ id: 'a', start: 0, end: 1 }] });
    assert.equal(segments[0].type, 'text');
    assert.equal(segments[0].speech_text, null);
});

test('rejects a non object stream', () => {
    for (const bad of [null, undefined, 42, 'x', []]) {
        assert.equal(validateStream(bad).errors.length, 1);
    }
});

test('rejects a stream without segments', () => {
    const result = validateStream({ version: '1.0' });
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /segments/);
});

test('rejects duplicate ids', () => {
    const result = validateStream({
        segments: [
            { id: 'a', start: 0, end: 1 },
            { id: 'a', start: 1, end: 2 },
        ],
    });
    assert.equal(result.errors.length, 1);
    assert.equal(result.segments.length, 1);
});

test('rejects end before start', () => {
    const result = validateStream({ segments: [{ id: 'a', start: 5, end: 2 }] });
    assert.equal(result.errors.length, 1);
    assert.equal(result.segments.length, 0);
});

test('rejects non numeric timestamps', () => {
    const result = validateStream({ segments: [{ id: 'a', start: 'zero', end: 2 }] });
    assert.equal(result.errors.length, 1);
});

test('rejects a segment without an id', () => {
    const result = validateStream({ segments: [{ start: 0, end: 1 }] });
    assert.equal(result.errors.length, 1);
});

test('warns but keeps an overlapping segment', () => {
    const result = validateStream({
        segments: [
            { id: 'a', start: 0, end: 3 },
            { id: 'b', start: 2, end: 4 },
        ],
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.warnings.length, 1);
    assert.equal(result.segments.length, 2);
});

test('warns on an unknown version and unknown type', () => {
    const result = validateStream({
        version: '2.0',
        segments: [{ id: 'a', type: 'video', start: 0, end: 1 }],
    });
    assert.equal(result.warnings.length, 2);
    assert.equal(result.segments[0].type, 'text');
});

test('splits clauses when a pause is configured', () => {
    assert.deepEqual(splitForPauses('x equals b, over two a, all squared', 0.6), [
        'x equals b',
        'over two a',
        'all squared',
    ]);
});

test('never emits a pause marker into spoken text', () => {
    const chunks = splitForPauses('a, b, c', 0.6);
    assert.ok(chunks.every((chunk) => !chunk.includes('[[')));
});

test('keeps one utterance when the pause is zero', () => {
    assert.deepEqual(splitForPauses('a, b', 0), ['a, b']);
});

test('keeps one utterance when there is nothing to split', () => {
    assert.deepEqual(splitForPauses('x squared', 0.6), ['x squared']);
});

test('speed ladder covers 0.75x to 2.0x', () => {
    assert.equal(SPEED_STEPS[0], 0.75);
    assert.equal(SPEED_STEPS[SPEED_STEPS.length - 1], 2.0);
});

test('speed ladder wraps at the top', () => {
    assert.equal(nextSpeed(2.0), 0.75);
    assert.equal(nextSpeed(1.0), 1.25);
    assert.equal(nextSpeed(0.75), 1.0);
});

test('speed ladder recovers from an unknown value', () => {
    assert.equal(nextSpeed(1.1), 0.75);
});

test('speed ladder steps down and wraps at the bottom', () => {
    assert.equal(prevSpeed(1.0), 0.75);
    assert.equal(prevSpeed(2.0), 1.75);
    assert.equal(prevSpeed(0.75), 2.0);
    assert.equal(prevSpeed(1.1), 0.75);
});
