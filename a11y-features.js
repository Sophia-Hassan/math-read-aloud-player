// pure helpers for profiles, the SUS questionnaire and sub-block highlighting.

export const DEFAULT_PROFILE = {
    verbosity: 'Medium',
    speechStyle: 'ClearSpeak',
    pauseLength: 0.6,
    capitalLetters: 'word',
    literalReading: false,
    currentSpeed: 1.0,
    pitch: 1,
    volume: 1,
    mathOnly: false,
    highlightStyle: 'background',
    highlightGranularity: 'block',
    focusMode: false,
    shortcutsEnabled: true,
    structurePreview: false,
};

export const BUILTIN_PROFILES = {
    default: {},
    exam: { verbosity: 'Verbose', pauseLength: 1, currentSpeed: 0.75, capitalLetters: 'word' },
    skim: { verbosity: 'Terse', pauseLength: 0, currentSpeed: 1.5, speechStyle: 'SimpleSpeak' },
    deep: { verbosity: 'Verbose', pauseLength: 0.6, highlightGranularity: 'sentence', focusMode: true },
    mathOnly: { mathOnly: true, verbosity: 'Verbose', pauseLength: 1 },
};

export function resolveProfile(name, saved = {}) {
    const overrides = BUILTIN_PROFILES[name] ?? saved[name];
    if (!overrides) return null;
    return { ...DEFAULT_PROFILE, ...overrides };
}

// perception-based presets, distinct from the task-based profiles above.
export const DISABILITY_PRESETS = {
    blindness: { verbosity: 'Verbose', speechStyle: 'ClearSpeak', pauseLength: 0.8, capitalLetters: 'word' },
    lowVision: { verbosity: 'Terse', speechStyle: 'ClearSpeak', pauseLength: 0.4, capitalLetters: 'none' },
    learning: { verbosity: 'Medium', speechStyle: 'SimpleSpeak', pauseLength: 0.6, capitalLetters: 'none' },
};

export function resolvePreset(name) {
    const overrides = DISABILITY_PRESETS[name];
    if (!overrides) return null;
    return { ...DEFAULT_PROFILE, ...overrides };
}

const STRUCTURE_NAMES = {
    mfrac: 'fraction',
    msqrt: 'square root',
    mroot: 'root',
    msup: 'power',
    msub: 'subscript',
    msubsup: 'subscript and power',
    mtable: 'matrix',
    munderover: 'sum or integral with limits',
    mover: 'accented expression',
    munder: 'labelled expression',
    mfenced: 'bracketed expression',
    menclose: 'enclosed expression',
};

// a short structural summary, so a reader gets the "glance" before the full reading.
export function describeStructure(mathElement) {
    if (!mathElement) return '';
    const found = [];
    const walk = (node, depth) => {
        if (depth > 2) return;
        for (const child of node.children || []) {
            const name = STRUCTURE_NAMES[child.tagName?.toLowerCase()];
            if (name) found.push(name);
            walk(child, depth + 1);
        }
    };
    walk(mathElement, 0);
    const unique = [...new Set(found)];
    if (!unique.length) return '';
    return `Structure: ${unique.slice(0, 4).join(', ')}.`;
}

export const SUS_ITEMS = [
    'I think that I would like to use this player frequently.',
    'I found the player unnecessarily complex.',
    'I thought the player was easy to use.',
    'I think that I would need the support of a technical person to be able to use this player.',
    'I found the various functions in this player were well integrated.',
    'I thought there was too much inconsistency in this player.',
    'I would imagine that most people would learn to use this player very quickly.',
    'I found the player very cumbersome to use.',
    'I felt very confident using the player.',
    'I needed to learn a lot of things before I could get going with this player.',
];

// standard SUS scoring: odd items contribute answer-1, even items 5-answer, sum times 2.5.
export function susScore(answers) {
    if (!Array.isArray(answers) || answers.length !== 10) return null;
    if (answers.some((a) => !Number.isInteger(a) || a < 1 || a > 5)) return null;
    const sum = answers.reduce((total, answer, index) => total + (index % 2 === 0 ? answer - 1 : 5 - answer), 0);
    return sum * 2.5;
}

// collapse whitespace while remembering where every kept character came from.
export function buildTextMap(textNodes) {
    let text = '';
    const map = [];
    let lastWasSpace = true;
    textNodes.forEach((node) => {
        const value = node.textContent || '';
        for (let offset = 0; offset < value.length; offset += 1) {
            const isSpace = /\s/.test(value[offset]);
            if (isSpace && lastWasSpace) continue;
            text += isSpace ? ' ' : value[offset];
            map.push({ node, offset });
            lastWasSpace = isSpace;
        }
    });
    if (text.endsWith(' ')) {
        text = text.slice(0, -1);
        map.pop();
    }
    return { text, map };
}

export function sentenceSpans(text) {
    const spans = [];
    const pattern = /[^.!?؟。]+[.!?؟。]*\s*/g;
    let match;
    while ((match = pattern.exec(text))) {
        const raw = match[0];
        const trimmed = raw.trimEnd();
        if (trimmed.trim()) spans.push({ start: match.index, end: match.index + trimmed.length });
        if (!raw.length) break;
    }
    return spans;
}

export function wordSpanAt(text, charIndex) {
    if (charIndex < 0 || charIndex >= text.length) return null;
    let start = charIndex;
    let end = charIndex;
    while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
    while (end < text.length && !/\s/.test(text[end])) end += 1;
    return end > start ? { start, end } : null;
}
