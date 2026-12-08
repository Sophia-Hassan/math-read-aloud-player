/**
 * Arabic MathML verbalizer.
 *
 * MathCAT ships rules for de/el/en/es/fi/fr/hu/id/ja/nb/pl/pt/ru/sv/vi/zh but not
 * Arabic, so mathmlToSpeech() falls back to English words around Arabic
 * identifiers ("س squared plus ص squared"). This module produces fully Arabic
 * speech for the MathML constructs used by the player, and spells numbers out as
 * Arabic words so the MOSS SentencePiece tokenizer never has to fall back to raw
 * bytes for Arabic-Indic digits.
 */

const ONES = ['صفر', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
const TEENS = [
    'عشرة',
    'أحد عشر',
    'اثنا عشر',
    'ثلاثة عشر',
    'أربعة عشر',
    'خمسة عشر',
    'ستة عشر',
    'سبعة عشر',
    'ثمانية عشر',
    'تسعة عشر',
];
const TENS = ['', 'عشرة', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS = ['', 'مئة', 'مئتان', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];

const OPERATORS = {
    '+': 'زائد',
    '-': 'ناقص',
    '−': 'ناقص',
    '–': 'ناقص',
    '=': 'يساوي',
    '≠': 'لا يساوي',
    '<': 'أصغر من',
    '>': 'أكبر من',
    '≤': 'أصغر من أو يساوي',
    '≥': 'أكبر من أو يساوي',
    '×': 'في',
    '·': 'في',
    '*': 'في',
    '÷': 'على',
    '/': 'على',
    '±': 'زائد أو ناقص',
    '∓': 'ناقص أو زائد',
    '%': 'بالمئة',
    '!': 'مضروب',
    '′': 'دقيقة',
    '″': 'ثانية',
    '(': '',
    ')': '',
    '[': '',
    ']': '',
    '{': '',
    '}': '',
    '|': '',
    ',': '',
    '،': '',
    '.': '',
    ':': '',
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EXTENDED_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function decodeEntities(text) {
    return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        }
        return ENTITIES[body] ?? match;
    });
}

function toAsciiDigits(text) {
    let out = '';
    for (const char of text) {
        const arabic = ARABIC_DIGITS.indexOf(char);
        const extended = EXTENDED_ARABIC_DIGITS.indexOf(char);
        if (arabic >= 0) out += String(arabic);
        else if (extended >= 0) out += String(extended);
        else if (char === '٫') out += '.';
        else out += char;
    }
    return out;
}

function under100(n) {
    if (n < 10) return ONES[n];
    if (n < 20) return TEENS[n - 10];
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return ones ? `${ONES[ones]} و${TENS[tens]}` : TENS[tens];
}

function under1000(n) {
    const hundreds = Math.floor(n / 100);
    const rest = n % 100;
    if (!hundreds) return under100(rest);
    return rest ? `${HUNDREDS[hundreds]} و${under100(rest)}` : HUNDREDS[hundreds];
}

function integerToWords(value) {
    if (value === 0) return ONES[0];
    if (value > 999999)
        return String(value)
            .split('')
            .map((digit) => ONES[Number(digit)])
            .join(' ');
    const thousands = Math.floor(value / 1000);
    const rest = value % 1000;
    const parts = [];
    if (thousands) {
        if (thousands === 1) parts.push('ألف');
        else if (thousands === 2) parts.push('ألفان');
        else if (thousands <= 10) parts.push(`${ONES[thousands]} آلاف`);
        else parts.push(`${under1000(thousands)} ألف`);
    }
    if (rest) parts.push(under1000(rest));
    return parts.join(' و');
}

export function numberToArabicWords(raw) {
    const text = toAsciiDigits(String(raw ?? '').trim()).replace(/\s+/g, '');
    if (!text) return '';
    const negative = text.startsWith('-');
    const body = negative ? text.slice(1) : text;
    const [whole, fraction] = body.split('.');
    if (!/^\d+$/.test(whole || '')) return String(raw ?? '').trim();
    const words = [integerToWords(Number(whole))];
    if (fraction && /^\d+$/.test(fraction)) {
        words.push(
            'فاصلة',
            fraction
                .split('')
                .map((digit) => ONES[Number(digit)])
                .join(' '),
        );
    }
    return `${negative ? 'سالب ' : ''}${words.join(' ')}`;
}

/**
 * Minimal MathML parser: enough for the markup produced by MathCAT demos and
 * browser outerHTML serialization, with no DOM dependency so it also runs in Node.
 */
export function parseMathML(xml) {
    const root = { tag: '#root', children: [], text: '' };
    const stack = [root];
    const pattern =
        /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/\s*([\w:.-]+)\s*>|<\s*([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
    let match;
    while ((match = pattern.exec(String(xml ?? ''))) !== null) {
        const [, cdata, closeTag, openTag, , selfClosing, text] = match;
        if (cdata !== undefined) {
            stack[stack.length - 1].children.push({ tag: '#text', children: [], text: decodeEntities(cdata) });
        } else if (closeTag) {
            const tag = closeTag.toLowerCase();
            for (let i = stack.length - 1; i > 0; i--) {
                if (stack[i].tag === tag) {
                    stack.length = i;
                    break;
                }
            }
        } else if (openTag) {
            const node = { tag: openTag.toLowerCase(), children: [], text: '' };
            stack[stack.length - 1].children.push(node);
            if (!selfClosing) stack.push(node);
        } else if (text !== undefined) {
            stack[stack.length - 1].children.push({ tag: '#text', children: [], text: decodeEntities(text) });
        }
    }
    return root;
}

function nodeText(node) {
    if (!node) return '';
    if (node.tag === '#text') return node.text;
    return node.children.map(nodeText).join('');
}

function child(node, index) {
    return node?.children?.[index];
}

function join(parts) {
    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function power(node) {
    const base = speak(child(node, 0));
    const exponentNode = child(node, 1);
    const exponent = toAsciiDigits(nodeText(exponentNode).trim());
    if (exponent === '2') return join([base, 'تربيع']);
    if (exponent === '3') return join([base, 'تكعيب']);
    return join([base, 'أس', speak(exponentNode)]);
}

function speak(node) {
    if (!node) return '';
    switch (node.tag) {
        case '#root':
        case 'math':
        case 'mrow':
        case 'mstyle':
        case 'mpadded':
        case 'mphantom':
        case 'semantics':
        case 'menclose':
        case 'mtable':
        case 'mtr':
        case 'mlabeledtr':
            return join(node.children.map(speak));
        case 'mi':
            return nodeText(node).trim();
        case 'mn':
            return numberToArabicWords(nodeText(node));
        case 'mo':
            return OPERATORS[nodeText(node).trim()] ?? '';
        case 'mtext':
        case 'ms':
            return nodeText(node).trim();
        case 'msup':
            return power(node);
        case 'msub':
            return join([speak(child(node, 0)), speak(child(node, 1))]);
        case 'msubsup':
            return join([power(node), speak(child(node, 2))]);
        case 'mfrac':
            return join([speak(child(node, 0)), 'على', speak(child(node, 1))]);
        case 'msqrt':
            return join(['جذر', speak(child(node, 0))]);
        case 'mroot':
            return join(['جذر', speak(child(node, 1)), 'للعدد', speak(child(node, 0))]);
        case 'mtd':
            return speak(child(node, 0));
        case 'mspace':
            return '';
        default:
            return join(node.children.map(speak));
    }
}

/**
 * @param {string} mathml MathML markup, usually an element's outerHTML.
 * @returns {string} Arabic speech text, or '' when the markup has no speakable content.
 */
export function mathmlToArabicSpeech(mathml) {
    return speak(parseMathML(mathml));
}
