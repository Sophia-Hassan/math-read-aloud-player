const ORT_VERSION = '1.22.0';
const ORT_DIST_URL = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const SPIECE_UNDERLINE = '\u2581';
const CHUNK_TOKEN_BUDGET = 75;
const MAX_UNIFORM = 0.99999994;
const DEFAULT_VOICES = { en: 'Ava', zh: 'Xiaoyu', ja: 'Soyo', ar: 'Ava' };
// MODIFIED: the shipped manifest has no Arabic voice group, so Arabic borrows the English voice.
const VOICE_GROUP_BY_LANG = { en: 'English', zh: 'Chinese', ja: 'Japanese', ar: 'English' };
const SENTENCE_END = new Set('.!?。！？；;؟');
const CLAUSE_SPLIT = new Set(',，、；;：:،');
const CLOSING = new Set('"\'”’)]}）】》」』');

class ProtoReader {
    constructor(bytes) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.pos = 0;
    }
    get done() {
        return this.pos >= this.bytes.length;
    }
    varint() {
        let result = 0,
            shift = 0,
            byte;
        do {
            byte = this.bytes[this.pos++];
            result += (byte & 0x7f) * 2 ** shift;
            shift += 7;
        } while (byte & 0x80);
        return result;
    }
    tag() {
        const value = this.varint();
        return [value >>> 3, value & 7];
    }
    lengthDelimited() {
        const length = this.varint();
        const slice = this.bytes.subarray(this.pos, this.pos + length);
        this.pos += length;
        return slice;
    }
    float32() {
        const value = this.view.getFloat32(this.pos, true);
        this.pos += 4;
        return value;
    }
    skip(wireType) {
        if (wireType === 0) this.varint();
        else if (wireType === 1) this.pos += 8;
        else if (wireType === 2) this.lengthDelimited();
        else if (wireType === 5) this.pos += 4;
        else throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
}

// SentencePiece BPE model (model_type 2) with byte fallback, parsed straight from tokenizer.model.
export class SentencePieceBpe {
    constructor(pieces) {
        this.pieceToId = new Map();
        this.userDefined = [];
        this.byteIds = new Array(256).fill(-1);
        this.unkId = 0;
        this.scores = pieces.map((p) => p.score);
        pieces.forEach((p, id) => {
            if (p.type === 2) this.unkId = id;
            else if (p.type === 6) {
                const match = /^<0x([0-9A-Fa-f]{2})>$/.exec(p.piece);
                if (match) this.byteIds[parseInt(match[1], 16)] = id;
            } else if (p.type === 1 || p.type === 4) {
                this.pieceToId.set(p.piece, id);
                if (p.type === 4) this.userDefined.push(p.piece);
            }
        });
        this.userDefined.sort((a, b) => b.length - a.length);
    }

    static parse(buffer) {
        const reader = new ProtoReader(new Uint8Array(buffer));
        const decoder = new TextDecoder();
        const pieces = [];
        while (!reader.done) {
            const [field, wireType] = reader.tag();
            if (field !== 1 || wireType !== 2) {
                reader.skip(wireType);
                continue;
            }
            const sub = new ProtoReader(reader.lengthDelimited());
            const piece = { piece: '', score: 0, type: 1 };
            while (!sub.done) {
                const [subField, subWire] = sub.tag();
                if (subField === 1) piece.piece = decoder.decode(sub.lengthDelimited());
                else if (subField === 2) piece.score = sub.float32();
                else if (subField === 3) piece.type = sub.varint();
                else sub.skip(subWire);
            }
            pieces.push(piece);
        }
        if (!pieces.length) throw new Error('tokenizer.model contains no pieces.');
        return new SentencePieceBpe(pieces);
    }

    normalize(text) {
        const collapsed = String(text ?? '')
            .normalize('NFKC')
            .replace(/\s+/g, ' ')
            .trim();
        return collapsed ? SPIECE_UNDERLINE + collapsed.replaceAll(' ', SPIECE_UNDERLINE) : '';
    }

    splitUserDefined(text) {
        const parts = [];
        let plain = '';
        for (let i = 0; i < text.length;) {
            const special = this.userDefined.find((piece) => text.startsWith(piece, i));
            if (special) {
                if (plain) {
                    parts.push({ text: plain, special: false });
                    plain = '';
                }
                parts.push({ text: special, special: true });
                i += special.length;
            } else {
                const char = String.fromCodePoint(text.codePointAt(i));
                plain += char;
                i += char.length;
            }
        }
        if (plain) parts.push({ text: plain, special: false });
        return parts;
    }

    encodeSegment(text) {
        let symbols = Array.from(text);
        for (;;) {
            let bestIndex = -1;
            let bestScore = -Infinity;
            for (let i = 0; i + 1 < symbols.length; i++) {
                const id = this.pieceToId.get(symbols[i] + symbols[i + 1]);
                if (id !== undefined && this.scores[id] > bestScore) {
                    bestScore = this.scores[id];
                    bestIndex = i;
                }
            }
            if (bestIndex < 0) break;
            symbols.splice(bestIndex, 2, symbols[bestIndex] + symbols[bestIndex + 1]);
        }
        const ids = [];
        const encoder = new TextEncoder();
        for (const symbol of symbols) {
            const id = this.pieceToId.get(symbol);
            if (id !== undefined) {
                ids.push(id);
                continue;
            }
            for (const byte of encoder.encode(symbol))
                ids.push(this.byteIds[byte] >= 0 ? this.byteIds[byte] : this.unkId);
        }
        return ids;
    }

    encode(text) {
        const normalized = this.normalize(text);
        if (!normalized) return [];
        return this.splitUserDefined(normalized).flatMap((part) =>
            part.special ? [this.pieceToId.get(part.text)] : this.encodeSegment(part.text),
        );
    }
}

async function fetchOk(url, init) {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`Failed to fetch ${url} (${response.status})`);
    return response;
}

async function fetchJson(url) {
    return (await fetchOk(url)).json();
}

async function fetchContentLength(url) {
    try {
        const response = await fetch(url, { method: 'HEAD' });
        const length = Number(response.headers.get('content-length'));
        return response.ok && Number.isFinite(length) ? length : 0;
    } catch {
        return 0;
    }
}

async function fetchBytes(url, onBytes) {
    const response = await fetchOk(url);
    if (!response.body || !onBytes) {
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (onBytes) onBytes(buffer.byteLength);
        return buffer;
    }
    const total = Number(response.headers.get('content-length'));
    let buffer = Number.isFinite(total) && total > 0 ? new Uint8Array(total) : new Uint8Array(1 << 20);
    let length = 0;
    const reader = response.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.length > buffer.length) {
            const grown = new Uint8Array(Math.max(buffer.length * 2, length + value.length));
            grown.set(buffer.subarray(0, length));
            buffer = grown;
        }
        buffer.set(value, length);
        length += value.length;
        onBytes(value.length);
    }
    return length === buffer.length ? buffer : buffer.subarray(0, length);
}

function resolveUrl(base, relative) {
    const absoluteBase = new URL(base, globalThis.location?.href ?? undefined);
    return new URL(relative, absoluteBase).href;
}

function withTrailingSlash(url) {
    return url.endsWith('/') ? url : `${url}/`;
}

function randomUniform() {
    return Math.min(MAX_UNIFORM, Math.max(0, Math.random()));
}

export class MossTTSEngine {
    constructor({
        ort,
        manifest,
        ttsMeta,
        codecMeta,
        tokenizer,
        sessions,
        codecUrl,
        ttsBaseUrl,
        codecBaseUrl,
        codecFiles,
    }) {
        this.ort = ort;
        this.manifest = manifest;
        this.ttsMeta = ttsMeta;
        this.codecMeta = codecMeta;
        this.tokenizer = tokenizer;
        this.sessions = sessions;
        this.codecUrl = codecUrl;
        this.ttsBaseUrl = ttsBaseUrl;
        this.codecBaseUrl = codecBaseUrl;
        this.codecFiles = codecFiles;
        this.codecStepSession = null;
    }

    static async load(manifestUrl, codecUrl, onProgress = () => {}, options = {}) {
        onProgress({ loaded: 0, total: 0, percent: null, message: 'Checking MOSS model files...' });
        const manifest = await fetchJson(manifestUrl);
        if (!manifest || typeof manifest !== 'object' || !manifest.tts_config || !manifest.prompt_templates) {
            throw new Error('MOSS manifest is empty or invalid.');
        }
        const ttsBaseUrl = resolveUrl(manifestUrl, './');
        const codecBaseUrl = withTrailingSlash(new URL(codecUrl, globalThis.location?.href ?? undefined).href);
        const codecMetaName =
            String(manifest.model_files.codec_meta || '')
                .split('/')
                .pop() || 'codec_browser_onnx_meta.json';
        const [ttsMeta, codecMeta] = await Promise.all([
            fetchJson(resolveUrl(ttsBaseUrl, manifest.model_files.tts_meta)),
            fetchJson(resolveUrl(codecBaseUrl, codecMetaName)),
        ]);

        const ort = options.ort ?? (await MossTTSEngine.loadOrt(options));
        const tokenizerBytes = await fetchBytes(resolveUrl(ttsBaseUrl, manifest.model_files.tokenizer_model));
        const tokenizer = SentencePieceBpe.parse(
            tokenizerBytes.buffer.slice(
                tokenizerBytes.byteOffset,
                tokenizerBytes.byteOffset + tokenizerBytes.byteLength,
            ),
        );

        const ttsSpecs = ['prefill', 'decode_step', 'local_fixed_sampled_frame'].map((key) => ({
            key,
            base: ttsBaseUrl,
            meta: ttsMeta,
            name: ttsMeta.files[key],
        }));
        const codecSpecs = [
            { key: 'decode_full', base: codecBaseUrl, meta: codecMeta, name: codecMeta.files.decode_full },
        ];
        const specs = [...ttsSpecs, ...codecSpecs];
        const dataUrls = new Map();
        for (const spec of specs) {
            for (const dataName of spec.meta.external_data_files[spec.name] ?? [])
                dataUrls.set(resolveUrl(spec.base, dataName), dataName);
        }
        const urlsToFetch = [...dataUrls.keys(), ...specs.map((spec) => resolveUrl(spec.base, spec.name))];
        const sizes = await Promise.all(urlsToFetch.map(fetchContentLength));
        const total = sizes.reduce((sum, size) => sum + size, 0);
        let loaded = 0;
        const report = (message) =>
            onProgress({
                loaded,
                total,
                percent: total ? Math.min(100, Math.round((loaded / total) * 100)) : null,
                message,
            });
        const addBytes = (count) => {
            loaded += count;
            report('Downloading MOSS models...');
        };

        const dataBuffers = new Map();
        for (const [url] of dataUrls) dataBuffers.set(url, await fetchBytes(url, addBytes));

        const sessions = {};
        for (const spec of specs) {
            report(`Initializing ${spec.name}...`);
            const modelBytes = await fetchBytes(resolveUrl(spec.base, spec.name), addBytes);
            sessions[spec.key] = await ort.InferenceSession.create(modelBytes, {
                executionProviders: ['wasm'],
                graphOptimizationLevel: 'all',
                externalData: (spec.meta.external_data_files[spec.name] ?? []).map((dataName) => ({
                    path: dataName,
                    data: dataBuffers.get(resolveUrl(spec.base, dataName)),
                })),
            });
        }
        report('MOSS models ready.');
        if (total === 0) onProgress({ loaded, total, percent: 100, message: 'MOSS models ready.' });
        return new MossTTSEngine({
            ort,
            manifest,
            ttsMeta,
            codecMeta,
            tokenizer,
            sessions,
            codecUrl,
            ttsBaseUrl,
            codecBaseUrl,
            codecFiles: codecMeta.files,
        });
    }

    static async loadOrt(options = {}) {
        const distUrl = withTrailingSlash(options.ortDistUrl || ORT_DIST_URL);
        const ort = await import(/* @vite-ignore */ `${distUrl}ort.wasm.min.mjs`);
        ort.env.wasm.wasmPaths = distUrl;
        ort.env.wasm.proxy = false;
        const isolated = globalThis.crossOriginIsolated === true;
        ort.env.wasm.numThreads = isolated
            ? Math.max(1, Math.min(4, globalThis.navigator?.hardwareConcurrency ?? 2))
            : 1;
        return ort;
    }

    encodeText(text) {
        return this.tokenizer.encode(text);
    }

    splitText(text) {
        const normalized = String(text ?? '')
            .replace(/\s+/g, ' ')
            .trim();
        const units = [];
        let current = '';
        for (const char of normalized) {
            current += char;
            if (SENTENCE_END.has(char)) {
                units.push(current);
                current = '';
            } else if (CLOSING.has(char) && units.length && !current.trim().replace(/[\s"'”’)\]}）】》」』]/g, '')) {
                units[units.length - 1] += current;
                current = '';
            }
        }
        if (current.trim()) units.push(current);

        const pieces = [];
        const pushOversize = (unit) => {
            if (this.encodeText(unit).length <= CHUNK_TOKEN_BUDGET) {
                pieces.push(unit);
                return;
            }
            const clauses = [];
            let buffer = '';
            for (const char of unit) {
                buffer += char;
                if (CLAUSE_SPLIT.has(char)) {
                    clauses.push(buffer);
                    buffer = '';
                }
            }
            if (buffer) clauses.push(buffer);
            if (clauses.length > 1) {
                clauses.forEach(pushOversize);
                return;
            }
            const words = unit.split(/(?<=\s)/);
            let line = '';
            for (const word of words) {
                if (line && this.encodeText(line + word).length > CHUNK_TOKEN_BUDGET) {
                    pieces.push(line);
                    line = '';
                }
                line += word;
            }
            if (line) pieces.push(line);
        };
        units.forEach(pushOversize);

        const chunks = [];
        for (const piece of pieces) {
            const last = chunks[chunks.length - 1];
            if (last !== undefined && this.encodeText(`${last} ${piece}`).length <= CHUNK_TOKEN_BUDGET)
                chunks[chunks.length - 1] = `${last} ${piece}`;
            else chunks.push(piece);
        }
        return chunks.map((chunk) => chunk.trim()).filter(Boolean);
    }

    resolveVoice(lang, voiceName) {
        const voices = this.manifest.builtin_voices;
        if (voiceName) {
            const named = voices.find((voice) => voice.voice === voiceName);
            if (!named) throw new Error(`Built-in voice not found: ${voiceName}`);
            return named;
        }
        const code = String(lang || 'en')
            .toLowerCase()
            .split('-')[0];
        const group = VOICE_GROUP_BY_LANG[code] ?? 'English';
        // MODIFIED: the shipped manifest only voices en/zh/ja, so other languages are
        // spoken by the English reference voice and will not sound native.
        if (!VOICE_GROUP_BY_LANG[code]) {
            console.warn(`MOSS has no "${code}" voice group; using the English reference voice.`);
        }
        const preferred = voices.find((voice) => voice.voice === (DEFAULT_VOICES[code] ?? DEFAULT_VOICES.en));
        return preferred ?? voices.find((voice) => voice.group.startsWith(group)) ?? voices[0];
    }

    buildRequestRows(promptAudioCodes, textTokenIds) {
        const {
            n_vq: nVq,
            audio_pad_token_id: pad,
            audio_start_token_id: audioStart,
            audio_end_token_id: audioEnd,
            audio_user_slot_token_id: userSlot,
        } = this.manifest.tts_config;
        const templates = this.manifest.prompt_templates;
        const rowWidth = nVq + 1;
        const textRows = (tokens) =>
            tokens.map((token) => {
                const row = new Array(rowWidth).fill(pad);
                row[0] = token;
                return row;
            });
        const audioRows = promptAudioCodes.map((codes) => {
            const row = new Array(rowWidth).fill(pad);
            row[0] = userSlot;
            for (let i = 0; i < Math.min(codes.length, nVq); i++) row[i + 1] = codes[i];
            return row;
        });
        return [
            ...textRows([...templates.user_prompt_prefix_token_ids, audioStart]),
            ...audioRows,
            ...textRows([
                audioEnd,
                ...templates.user_prompt_after_reference_token_ids,
                ...textTokenIds,
                ...templates.assistant_prompt_prefix_token_ids,
                audioStart,
            ]),
        ];
    }

    tensor(type, data, dims) {
        return new this.ort.Tensor(type, data, dims);
    }

    async generateFrames(rows, { maxNewFrames, onFrame } = {}) {
        const cfg = this.manifest.tts_config;
        const nVq = cfg.n_vq;
        const rowWidth = nVq + 1;
        const hidden = this.ttsMeta.model_config.hidden_size;
        const codebookSize = this.ttsMeta.model_config.audio_codebook_sizes[0];
        const limit = maxNewFrames ?? this.manifest.generation_defaults.max_new_frames;
        const seq = rows.length;

        const inputIds = new Int32Array(seq * rowWidth);
        rows.forEach((row, r) => inputIds.set(row, r * rowWidth));
        const prefillOut = await this.sessions.prefill.run({
            input_ids: this.tensor('int32', inputIds, [1, seq, rowWidth]),
            attention_mask: this.tensor('int32', new Int32Array(seq).fill(1), [1, seq]),
        });
        const lastHidden = (tensor) => {
            const steps = tensor.dims[1];
            return this.tensor('float32', tensor.data.slice((steps - 1) * hidden, steps * hidden), [1, hidden]);
        };
        let globalHidden = lastHidden(prefillOut.global_hidden);
        let past = {};
        for (const name of this.ttsMeta.onnx.prefill_output_names.slice(1))
            past[name.replace('present_', 'past_')] = prefillOut[name];
        let pastValidLength = seq;

        const seenMask = new Int32Array(nVq * codebookSize);
        const frames = [];
        for (let step = 0; step < limit; step++) {
            const audioU = new Float32Array(nVq);
            for (let i = 0; i < nVq; i++) audioU[i] = randomUniform();
            const sampled = await this.sessions.local_fixed_sampled_frame.run({
                global_hidden: globalHidden,
                repetition_seen_mask: this.tensor('int32', seenMask, [1, nVq, codebookSize]),
                assistant_random_u: this.tensor('float32', new Float32Array([randomUniform()]), [1]),
                audio_random_u: this.tensor('float32', audioU, [1, nVq]),
            });
            if (!Number(sampled.should_continue.data[0])) break;
            const frame = Array.from(sampled.frame_token_ids.data, Number);
            frame.forEach((token, channel) => {
                if (token >= 0 && token < codebookSize) seenMask[channel * codebookSize + token] = 1;
            });
            frames.push(frame);

            const nextRow = new Int32Array(rowWidth).fill(cfg.audio_pad_token_id);
            nextRow[0] = cfg.audio_assistant_slot_token_id;
            nextRow.set(frame, 1);
            const decodeOut = await this.sessions.decode_step.run({
                input_ids: this.tensor('int32', nextRow, [1, 1, rowWidth]),
                past_valid_lengths: this.tensor('int32', new Int32Array([pastValidLength]), [1]),
                ...past,
            });
            globalHidden = lastHidden(decodeOut.global_hidden);
            pastValidLength += 1;
            past = {};
            for (const name of this.ttsMeta.onnx.decode_output_names.slice(1))
                past[name.replace('present_', 'past_')] = decodeOut[name];
            if (onFrame) onFrame(frames, step, frame);
        }
        return frames;
    }

    framesToCodes(frames) {
        const nVq = this.manifest.tts_config.n_vq;
        const codes = new Int32Array(frames.length * nVq);
        frames.forEach((frame, f) => codes.set(frame.slice(0, nVq), f * nVq));
        return codes;
    }

    interleave(channelArrays) {
        const channels = channelArrays.length;
        const length = channelArrays[0]?.length ?? 0;
        const out = new Float32Array(length * channels);
        channelArrays.forEach((channel, c) => {
            for (let i = 0; i < length; i++) out[i * channels + c] = channel[i];
        });
        return out;
    }

    async decodeFull(frames) {
        const nVq = this.manifest.tts_config.n_vq;
        const out = await this.sessions.decode_full.run({
            audio_codes: this.tensor('int32', this.framesToCodes(frames), [1, frames.length, nVq]),
            audio_code_lengths: this.tensor('int32', new Int32Array([frames.length]), [1]),
        });
        const [, channels, total] = out.audio.dims;
        const length = Math.min(Number(out.audio_lengths.data[0]), total);
        const channelArrays = [];
        for (let c = 0; c < channels; c++) channelArrays.push(out.audio.data.slice(c * total, c * total + length));
        return this.interleave(channelArrays);
    }

    async getCodecStepSession() {
        if (this.codecStepSession) return this.codecStepSession;
        const name = this.codecMeta.files.decode_step;
        const dataName = this.codecMeta.external_data_files[name][0];
        const [model, data] = await Promise.all([
            fetchBytes(resolveUrl(this.codecBaseUrl, name)),
            fetchBytes(resolveUrl(this.codecBaseUrl, dataName)),
        ]);
        this.codecStepSession = await this.ort.InferenceSession.create(model, {
            executionProviders: ['wasm'],
            externalData: [{ path: dataName, data }],
        });
        return this.codecStepSession;
    }

    async decodeStreaming(frames, batchSize = 8) {
        const session = await this.getCodecStepSession();
        const nVq = this.manifest.tts_config.n_vq;
        const spec = this.codecMeta.streaming_decode;
        const zeros = (type, shape, fill = 0) => {
            const size = shape.reduce((a, b) => a * b, 1);
            const Ctor = type === 'int32' ? Int32Array : Float32Array;
            return this.tensor(type, new Ctor(size).fill(fill), shape);
        };
        let state = {};
        for (const t of spec.transformer_offsets) state[t.input_name] = zeros('int32', t.shape);
        for (const a of spec.attention_caches) {
            state[a.offset_input_name] = zeros('int32', a.offset_shape);
            state[a.cached_keys_input_name] = zeros('float32', a.cache_shape);
            state[a.cached_values_input_name] = zeros('float32', a.cache_shape);
            state[a.cached_positions_input_name] = zeros('int32', a.positions_shape, -1);
        }
        const perChannel = [[], []];
        for (let start = 0; start < frames.length; start += batchSize) {
            const chunk = frames.slice(start, start + batchSize);
            const out = await session.run({
                audio_codes: this.tensor('int32', this.framesToCodes(chunk), [1, chunk.length, nVq]),
                audio_code_lengths: this.tensor('int32', new Int32Array([chunk.length]), [1]),
                ...state,
            });
            const [, channels, total] = out.audio.dims;
            const length = Math.min(Number(out.audio_lengths.data[0]), total);
            for (let c = 0; c < channels; c++) perChannel[c].push(out.audio.data.slice(c * total, c * total + length));
            state = {};
            for (const t of spec.transformer_offsets) state[t.input_name] = out[t.output_name];
            for (const a of spec.attention_caches) {
                state[a.offset_input_name] = out[a.offset_output_name];
                state[a.cached_keys_input_name] = out[a.cached_keys_output_name];
                state[a.cached_values_input_name] = out[a.cached_values_output_name];
                state[a.cached_positions_input_name] = out[a.cached_positions_output_name];
            }
        }
        const merged = perChannel.map((parts) => {
            const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
            let offset = 0;
            for (const part of parts) {
                out.set(part, offset);
                offset += part.length;
            }
            return out;
        });
        return this.interleave(merged);
    }

    async decodeAudio(frames) {
        try {
            return await this.decodeFull(frames);
        } catch (error) {
            console.warn('MOSS full codec decode failed; using streaming decoder:', error);
            return this.decodeStreaming(frames);
        }
    }

    async generate(text, lang = 'en', options = {}) {
        const chunks = this.splitText(text);
        if (!chunks.length) throw new Error('No text to synthesize.');
        const voice = this.resolveVoice(lang, options.voice);
        const { sample_rate: sampleRate, channels } = this.codecMeta.codec_config;
        const parts = [];
        for (let i = 0; i < chunks.length; i++) {
            const rows = this.buildRequestRows(voice.prompt_audio_codes, this.encodeText(chunks[i]));
            const frames = await this.generateFrames(rows, { maxNewFrames: options.maxNewFrames });
            if (!frames.length) throw new Error('MOSS produced no audio frames.');
            parts.push(await this.decodeAudio(frames));
            if (i < chunks.length - 1) {
                const pause = /[.!?。！？]["'”’)]*$/.test(chunks[i].trim()) ? 0.4 : 0.24;
                parts.push(new Float32Array(Math.round(sampleRate * pause) * channels));
            }
        }
        const pcm = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
        let offset = 0;
        for (const part of parts) {
            pcm.set(part, offset);
            offset += part.length;
        }
        return pcmToWav(pcm, sampleRate, channels);
    }

    async play(blob) {
        if (!(blob instanceof Blob)) throw new TypeError('Expected an audio Blob.');
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        try {
            await new Promise((resolve, reject) => {
                audio.addEventListener('ended', resolve, { once: true });
                audio.addEventListener('error', () => reject(new Error('Neural audio playback failed.')), {
                    once: true,
                });
                audio.play().catch(reject);
            });
        } finally {
            URL.revokeObjectURL(url);
        }
    }
}

// Converts interleaved Float32 PCM (any channel count) to 16-bit WAV.
export function pcmToWav(pcmData, sampleRate = 48000, channels = 1) {
    const samples = pcmData instanceof Float32Array ? pcmData : Float32Array.from(pcmData);
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset, value) =>
        [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
    write(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    write(8, 'WAVE');
    write(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => {
        const clipped = Math.max(-1, Math.min(1, sample));
        view.setInt16(44 + index * 2, clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff, true);
    });
    return new Blob([buffer], { type: 'audio/wav' });
}
