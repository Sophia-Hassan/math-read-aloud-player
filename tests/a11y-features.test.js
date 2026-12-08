import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BUILTIN_PROFILES,
    DEFAULT_PROFILE,
    SUS_ITEMS,
    buildTextMap,
    resolveProfile,
    sentenceSpans,
    susScore,
    wordSpanAt,
} from '../a11y-features.js';

test('SUS scoring follows the standard formula', () => {
    assert.equal(SUS_ITEMS.length, 10);
    assert.equal(susScore([5, 1, 5, 1, 5, 1, 5, 1, 5, 1]), 100);
    assert.equal(susScore([1, 5, 1, 5, 1, 5, 1, 5, 1, 5]), 0);
    assert.equal(susScore([3, 3, 3, 3, 3, 3, 3, 3, 3, 3]), 50);
    assert.equal(susScore([4, 2, 4, 2, 4, 2, 4, 2, 4, 2]), 75);
});

test('SUS scoring rejects incomplete or out-of-range answers', () => {
    assert.equal(susScore([5, 1, 5]), null);
    assert.equal(susScore([5, 1, 5, 1, 5, 1, 5, 1, 5, NaN]), null);
    assert.equal(susScore([6, 1, 5, 1, 5, 1, 5, 1, 5, 1]), null);
});

test('profiles resolve on top of the defaults', () => {
    assert.deepEqual(resolveProfile('default'), DEFAULT_PROFILE);
    const exam = resolveProfile('exam');
    assert.equal(exam.verbosity, 'Verbose');
    assert.equal(exam.highlightStyle, DEFAULT_PROFILE.highlightStyle);
    assert.equal(resolveProfile('mine', { mine: { pitch: 1.4 } }).pitch, 1.4);
    assert.equal(resolveProfile('missing'), null);
    assert.ok(Object.keys(BUILTIN_PROFILES).includes('mathOnly'));
});

test('text map collapses whitespace and keeps node offsets', () => {
    const a = { textContent: '  Hello   world.' };
    const b = { textContent: '\n Second  one! ' };
    const { text, map } = buildTextMap([a, b]);
    assert.equal(text, 'Hello world. Second one!');
    assert.equal(map.length, text.length);
    assert.deepEqual(map[0], { node: a, offset: 2 });
    assert.equal(map[text.indexOf('S')].node, b);
});

test('sentence spans cover each sentence, including Arabic question marks', () => {
    const text = 'One. Two words! ما هذا؟ Last';
    const spans = sentenceSpans(text).map((s) => text.slice(s.start, s.end));
    assert.deepEqual(spans, ['One.', 'Two words!', 'ما هذا؟', 'Last']);
});

test('word span finds the word around a character', () => {
    const text = 'solve for x now';
    assert.deepEqual(wordSpanAt(text, 0), { start: 0, end: 5 });
    assert.deepEqual(wordSpanAt(text, 7), { start: 6, end: 9 });
    assert.equal(wordSpanAt(text, 99), null);
});
