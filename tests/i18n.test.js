import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, SUPPORTED_LANGS, direction, resolveLang, translate } from '../i18n.js';

test('every language defines the same keys as English', () => {
    const english = Object.keys(STRINGS.en).sort();
    for (const lang of SUPPORTED_LANGS) {
        assert.deepEqual(Object.keys(STRINGS[lang]).sort(), english, `${lang} key set differs from en`);
    }
});

test('no translation is left empty', () => {
    for (const lang of SUPPORTED_LANGS) {
        for (const [key, value] of Object.entries(STRINGS[lang])) {
            assert.equal(typeof value, 'string', `${lang}.${key} is not a string`);
            assert.ok(value.trim().length > 0, `${lang}.${key} is empty`);
        }
    }
});

test('resolveLang maps regional tags to their base language', () => {
    assert.equal(resolveLang('ar-EG'), 'ar');
    assert.equal(resolveLang('AR'), 'ar');
    assert.equal(resolveLang('en-GB'), 'en');
    assert.equal(resolveLang('de'), 'en');
    assert.equal(resolveLang(undefined), 'en');
    assert.equal(resolveLang(null), 'en');
});

test('direction reports rtl for Arabic only', () => {
    assert.equal(direction('ar'), 'rtl');
    assert.equal(direction('ar-SA'), 'rtl');
    assert.equal(direction('en'), 'ltr');
    assert.equal(direction('pl'), 'ltr');
});

test('translate substitutes placeholders', () => {
    assert.equal(translate('en', 'audioSourceSelected', { label: 'Narration' }), 'Audio source: Narration.');
    assert.equal(translate('ar', 'couldNotSpeak', { id: 'm1' }), 'تعذّر نطق m1؛ سيُستأنف السرد.');
});

test('translate leaves unknown placeholders intact and falls back for unknown keys', () => {
    assert.equal(translate('en', 'audioSourceSelected', {}), 'Audio source: {label}.');
    assert.equal(translate('en', 'doesNotExist'), 'doesNotExist');
    assert.equal(translate('ar', 'doesNotExist'), 'doesNotExist');
});

test('Arabic strings contain no Latin letters in the control labels', () => {
    const latin = /[A-Za-z]/;
    const keys = [
        'play',
        'pause',
        'previousSection',
        'nextSection',
        'speechSettings',
        'highContrast',
        'playbackSpeed',
        'collapsePlayer',
        'expandPlayer',
        'volume',
        'voice',
        'verbosity',
        'ruleSet',
        'readingMode',
        'resetDefaults',
    ];
    for (const key of keys) {
        assert.ok(!latin.test(STRINGS.ar[key]), `ar.${key} still contains Latin text: ${STRINGS.ar[key]}`);
    }
});
