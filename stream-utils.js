// Pure helpers shared by the player and the unit tests; no DOM access.

export const STREAM_VERSION = '1.0';

// Validates a marked stream; errors reject it, warnings keep it usable.
export function validateStream(data) {
    const errors = [];
    const warnings = [];
    const segments = [];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { segments, metadata: {}, errors: ['The marked stream is not a JSON object.'], warnings };
    }
    const metadata =
        data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata) ? data.metadata : {};
    if (data.version !== undefined && String(data.version) !== STREAM_VERSION) {
        warnings.push(`Unknown marked-stream version "${data.version}"; expected "${STREAM_VERSION}".`);
    }
    if (!Array.isArray(data.segments)) {
        errors.push('The marked stream has no "segments" array.');
        return { segments, metadata, errors, warnings };
    }
    const seen = new Set();
    let previousEnd = -Infinity;
    data.segments.forEach((raw, index) => {
        const where = `segments[${index}]`;
        if (!raw || typeof raw !== 'object') {
            errors.push(`${where} is not an object.`);
            return;
        }
        const id = typeof raw.id === 'string' ? raw.id.trim() : '';
        if (!id) {
            errors.push(`${where} has no string "id".`);
            return;
        }
        if (seen.has(id)) {
            errors.push(`${where} repeats the id "${id}".`);
            return;
        }
        let type = 'text';
        if (raw.type === 'math') {
            type = 'math';
        } else if (raw.type !== undefined && raw.type !== 'text') {
            warnings.push(`${where} has unknown type "${raw.type}"; treated as "text".`);
        }
        const start = Number(raw.start);
        const end = Number(raw.end);
        if (!Number.isFinite(start) || !Number.isFinite(end)) {
            errors.push(`${where} ("${id}") needs numeric start and end.`);
            return;
        }
        if (end <= start) {
            errors.push(`${where} ("${id}") ends at ${end} before it starts at ${start}.`);
            return;
        }
        if (start < previousEnd - 0.001) {
            warnings.push(`${where} ("${id}") overlaps the previous segment.`);
        }
        previousEnd = Math.max(previousEnd, end);
        seen.add(id);
        segments.push({
            id,
            type,
            start,
            end,
            speech_text: typeof raw.speech_text === 'string' ? raw.speech_text : null,
            intent: typeof raw.intent === 'string' ? raw.intent : null,
        });
    });
    return { segments, metadata, errors, warnings };
}

// Splits spoken math into clauses so a real silence can sit between them.
export function splitForPauses(text, pauseLength) {
    const gap = Number(pauseLength) || 0;
    if (gap <= 0) return [String(text)];
    const parts = String(text)
        .split(/,\s+/)
        .map((part) => part.trim())
        .filter(Boolean);
    return parts.length ? parts : [String(text)];
}

export const SPEED_STEPS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

// Returns the next playback speed in the 0.75x-2.0x ladder, wrapping at the top.
export function nextSpeed(current) {
    const index = SPEED_STEPS.indexOf(Number(current));
    return SPEED_STEPS[(index + 1) % SPEED_STEPS.length];
}

// Returns the previous playback speed, wrapping at the bottom.
export function prevSpeed(current) {
    const index = SPEED_STEPS.indexOf(Number(current));
    if (index === -1) return SPEED_STEPS[0];
    return SPEED_STEPS[(index - 1 + SPEED_STEPS.length) % SPEED_STEPS.length];
}
