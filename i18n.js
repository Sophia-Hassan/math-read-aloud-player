// UI strings for the player chrome; document content keeps its own lang attributes.

export const STRINGS = {
    en: {
        dir: 'ltr',
        audioControls: 'Audio Player Controls',
        documentContent: 'Document content',
        previousSection: 'Previous section',
        nextSection: 'Next section',
        play: 'Play',
        pause: 'Pause',
        playTitle: 'Play (Space)',
        pauseTitle: 'Pause (Space)',
        playOrPause: 'Play or pause (Space)',
        replayEquation: 'Replay current equation',
        pauseEquation: 'Pause equation speech',
        resumeEquation: 'Resume equation speech',
        audioProgress: 'Audio progress',
        speechSettings: 'Speech settings',
        highContrast: 'High contrast',
        enableHighContrast: 'Enable high contrast',
        disableHighContrast: 'Disable high contrast',
        playbackSpeed: 'Playback speed',
        collapsePlayer: 'Collapse player',
        expandPlayer: 'Expand player',
        speechEngine: 'Speech engine',
        engineBrowser: 'Browser (instant)',
        engineNeural: 'MOSS neural (experimental)',
        mossLoading: 'MOSS model loading',
        mossDefaultHint: 'Browser speech is the default. Neural mode needs local MOSS models.',
        audioSource: 'Audio source',
        volume: 'Volume',
        narrationVolume: 'Narration volume',
        voice: 'Voice',
        systemVoice: 'System voice',
        autoVoice: 'Automatic (match the text language)',
        noVoices: 'No system voices available',
        mathSpeech: 'Math speech',
        verbosity: 'Verbosity',
        terse: 'Terse',
        medium: 'Medium',
        verbose: 'Verbose',
        ruleSet: 'Rule set',
        pauseBetweenClauses: 'Pause between clauses',
        none: 'None',
        short: 'Short',
        long: 'Long',
        capitalLetters: 'Capital letters',
        capsWord: 'Say "cap" before the letter',
        capsSilent: 'Do not announce capitals',
        readingMode: 'Reading mode',
        intentMode: 'Meaning (use math intent)',
        literalMode: 'Literal (read the symbols)',
        resetDefaults: 'Reset to defaults',
        playing: 'Playing',
        paused: 'Paused',
        playbackFinished: 'Playback finished',
        speakingMath: 'Speaking math equation...',
        equationPaused: 'Equation speech paused',
        equationResumed: 'Equation speech resumed',
        equationReplayed: 'Equation replayed',
        noAudioSource: 'No audio source was provided.',
        audioSourceSelected: 'Audio source: {label}.',
        noMarkedStream: 'No marked stream was provided.',
        streamInvalid: 'The marked stream is invalid; highlighting is disabled.',
        streamLoadFailed: 'The marked stream could not be loaded.',
        mathcatWasmFailed:
            'The MathCAT WebAssembly module could not be loaded (wrong media type or blocked by the server).',
        mathcatStartFailed: 'The MathCAT math reader could not start.',
        mathReadLiterally: '{hint} Math will be read literally.',
        profileReset: 'Speech settings reset to defaults.',
        mossChecking: 'Checking local MOSS model files...',
        loadingMathReader: 'Loading the math reader...',
        mossReady: 'MOSS models ready.',
        mossUnavailable: 'MOSS is unavailable; using browser speech.',
        neuralUnavailable: 'Neural speech unavailable. Using browser speech.',
        neuralInferenceUnavailable: 'Neural inference unavailable; using browser speech.',
        couldNotSpeak: 'Could not speak {id}; continuing with the narration.',
        mathReaderUnavailable: 'Math reader unavailable; reading {id} literally.',
    },
    ar: {
        dir: 'rtl',
        audioControls: 'أدوات التحكم في مشغل الصوت',
        documentContent: 'محتوى المستند',
        previousSection: 'المقطع السابق',
        nextSection: 'المقطع التالي',
        play: 'تشغيل',
        pause: 'إيقاف مؤقت',
        playTitle: 'تشغيل (مسافة)',
        pauseTitle: 'إيقاف مؤقت (مسافة)',
        playOrPause: 'تشغيل أو إيقاف مؤقت (مسافة)',
        replayEquation: 'إعادة سماع المعادلة الحالية',
        pauseEquation: 'إيقاف قراءة المعادلة مؤقتًا',
        resumeEquation: 'متابعة قراءة المعادلة',
        audioProgress: 'تقدم الصوت',
        speechSettings: 'إعدادات النطق',
        highContrast: 'تباين عالٍ',
        enableHighContrast: 'تفعيل التباين العالي',
        disableHighContrast: 'إيقاف التباين العالي',
        playbackSpeed: 'سرعة التشغيل',
        collapsePlayer: 'طيّ المشغل',
        expandPlayer: 'توسيع المشغل',
        speechEngine: 'محرك النطق',
        engineBrowser: 'المتصفح (فوري)',
        engineNeural: 'MOSS العصبي (تجريبي)',
        mossLoading: 'جارٍ تحميل نموذج MOSS',
        mossDefaultHint: 'نطق المتصفح هو الافتراضي. يتطلب الوضع العصبي نماذج MOSS المحلية.',
        audioSource: 'مصدر الصوت',
        volume: 'مستوى الصوت',
        narrationVolume: 'مستوى صوت السرد',
        voice: 'الصوت',
        systemVoice: 'صوت النظام',
        autoVoice: 'تلقائي (مطابقة لغة النص)',
        noVoices: 'لا توجد أصوات نظام متاحة',
        mathSpeech: 'نطق الرياضيات',
        verbosity: 'مستوى التفصيل',
        terse: 'موجز',
        medium: 'متوسط',
        verbose: 'مفصّل',
        ruleSet: 'مجموعة القواعد',
        pauseBetweenClauses: 'الوقفة بين الجمل',
        none: 'بلا',
        short: 'قصيرة',
        long: 'طويلة',
        capitalLetters: 'الحروف الكبيرة',
        capsWord: 'قول "كاب" قبل الحرف',
        capsSilent: 'عدم ذكر الحروف الكبيرة',
        readingMode: 'وضع القراءة',
        intentMode: 'المعنى (استخدام دلالة الرياضيات)',
        literalMode: 'حرفي (قراءة الرموز)',
        resetDefaults: 'إعادة التعيين إلى الافتراضي',
        playing: 'قيد التشغيل',
        paused: 'متوقف مؤقتًا',
        playbackFinished: 'انتهى التشغيل',
        speakingMath: 'جارٍ نطق المعادلة...',
        equationPaused: 'تم إيقاف قراءة المعادلة مؤقتًا',
        equationResumed: 'تمت متابعة قراءة المعادلة',
        equationReplayed: 'تمت إعادة سماع المعادلة',
        noAudioSource: 'لم يتم توفير مصدر صوت.',
        audioSourceSelected: 'مصدر الصوت: {label}.',
        noMarkedStream: 'لم يتم توفير ملف التوقيت.',
        streamInvalid: 'ملف التوقيت غير صالح؛ تم تعطيل الإبراز.',
        streamLoadFailed: 'تعذّر تحميل ملف التوقيت.',
        mathcatWasmFailed: 'تعذّر تحميل وحدة MathCAT من نوع WebAssembly (نوع وسائط خاطئ أو حجب من الخادم).',
        mathcatStartFailed: 'تعذّر تشغيل قارئ الرياضيات MathCAT.',
        mathReadLiterally: '{hint} ستُقرأ الرياضيات قراءة حرفية.',
        profileReset: 'تمت إعادة إعدادات النطق إلى الافتراضي.',
        mossChecking: 'جارٍ التحقق من ملفات نموذج MOSS المحلية...',
        loadingMathReader: 'جارٍ تحميل قارئ الرياضيات...',
        mossReady: 'نماذج MOSS جاهزة.',
        mossUnavailable: 'MOSS غير متاح؛ سيُستخدم نطق المتصفح.',
        neuralUnavailable: 'النطق العصبي غير متاح. سيُستخدم نطق المتصفح.',
        neuralInferenceUnavailable: 'تعذّر الاستدلال العصبي؛ سيُستخدم نطق المتصفح.',
        couldNotSpeak: 'تعذّر نطق {id}؛ سيُستأنف السرد.',
        mathReaderUnavailable: 'قارئ الرياضيات غير متاح؛ ستُقرأ {id} قراءة حرفية.',
    },
};

export const SUPPORTED_LANGS = Object.keys(STRINGS);

// Resolve an attribute / document language to a supported UI language.
export function resolveLang(candidate, fallback = 'en') {
    const base = String(candidate || '')
        .toLowerCase()
        .split('-')[0];
    if (STRINGS[base]) return base;
    return STRINGS[fallback] ? fallback : 'en';
}

export function direction(lang) {
    return STRINGS[resolveLang(lang)]?.dir || 'ltr';
}

// Translate one key; unknown keys fall back to English, then to the key itself.
export function translate(lang, key, params = {}) {
    const table = STRINGS[resolveLang(lang)];
    const template = table?.[key] ?? STRINGS.en[key] ?? key;
    return String(template).replace(/\{(\w+)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
    );
}

// Apply a language to a subtree: text, aria-label and title are set from data-i18n*.
export function applyTranslations(root, lang) {
    if (!root?.querySelectorAll) return;
    root.querySelectorAll('[data-i18n]').forEach((el) => {
        el.textContent = translate(lang, el.getAttribute('data-i18n'));
    });
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
        el.setAttribute('aria-label', translate(lang, el.getAttribute('data-i18n-aria')));
    });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
        el.setAttribute('title', translate(lang, el.getAttribute('data-i18n-title')));
    });
}
