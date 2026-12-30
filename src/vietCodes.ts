// The Vietnamese pronunciation codes of a Shadowing sentence's words, worked
// out as the Django app's api/shadowing_views.py does (_sentence_viet_words,
// _stress_viet_codes), with wink-nlp in place of spaCy. Display only: a failure
// never stops a request, the codes are just missing.

import { wordTags } from './nlp.js';
import { generatedCodes, savedCodes } from './vietDictionary.js';

// The Vietnamese dictionary's source name (its entries' codes come first).
const VIET_DICT_SOURCE = 'ho-ngoc-duc-stardict';

// The parts of speech that change a generated code (Django's _SPACY_POS).
const GENERATED_POS: Record<string, string> = { VERB: 'verb', AUX: 'verb', NOUN: 'noun' };

// How the dictionary labels each part of speech (Universal POS tag): English
// names and the Vietnamese dictionary's (matched by their start, so "danh từ,
// số nhiều ..." is a noun). The Django app's _DICT_LABELS.
const DICT_LABELS: Record<string, string[]> = {
    VERB: ['verb', 'động từ'],
    AUX: ['verb', 'động từ'],
    NOUN: ['noun', 'danh từ'],
    PROPN: ['noun', 'danh từ'],
    ADJ: ['adjective', 'tính từ'],
    ADV: ['adverb', 'phó từ'],
    ADP: ['preposition', 'giới từ'],
    CCONJ: ['conjunction', 'liên từ'],
    SCONJ: ['conjunction', 'liên từ'],
    PRON: ['pronoun', 'đại từ'],
    DET: ['article', 'determiner', 'mạo từ', 'tính từ chỉ định', 'đại từ chỉ định', 'tính từ sở hữu'],
};

export type VietSource = 'dictionary' | 'generated';

export interface VietWord {
    word: string; // as written in the sentence
    pos: string | null; // wink-nlp's tag
    code: string | null;
    from: VietSource;
}

const keyOf = (w: string) => w.toLowerCase().replace(/^'+|'+$/g, '');

// The first alternative of a saved viet_pron_code (a JSON array such as
// '["ờ"]', or plain text), or null.
function firstCode(saved: string | null): string | null {
    if (!saved?.trim()) return null;
    let value: unknown = saved;
    try {
        value = JSON.parse(saved);
    } catch {
        // plain text
    }
    if (Array.isArray(value)) value = value.find((v) => typeof v === 'string' && v.trim());
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// The code of the entry for part of speech `tag` among a word's entries: the
// first whose label is that part of speech, else the word's first entry.
function pickEntry(entries: { label: string; code: string }[], tag: string | null): string {
    const labels = tag ? (DICT_LABELS[tag] ?? []) : [];
    return (entries.find((e) => labels.some((l) => e.label.startsWith(l))) ?? entries[0]!).code;
}

// Every word of `sentence` (its runs of letters and apostrophes), one entry per
// word position, in order. A word in the dictionary gets its saved code: the
// entry for its part of speech in the sentence ("record" as a verb gets the
// verb's code), else its first entry (from: "dictionary"). Any other word gets
// a code VietDictionary makes for that part of speech (from: "generated").
// code is null for a word in neither, or when VietDictionary can't be reached.
export async function sentenceVietWords(sentence: string): Promise<VietWord[]> {
    const text = sentence.slice(0, 1000);
    const matches = text.match(/[A-Za-z']+/g) ?? [];
    const tags = wordTags(text);
    const keys = [...new Set(matches.map(keyOf).filter(Boolean))];

    // word -> its entries, the Vietnamese dictionary's first, then by id
    const saved = new Map<string, { label: string; code: string }[]>();
    try {
        const rows = [...(await savedCodes(keys))].sort(
            (a, b) => Number(a[1] !== VIET_DICT_SOURCE) - Number(b[1] !== VIET_DICT_SOURCE) || a[4] - b[4],
        );
        for (const [head, , name, code] of rows) {
            const first = firstCode(code);
            if (!first) continue;
            const k = head.toLowerCase();
            saved.set(k, [...(saved.get(k) ?? []), { label: (name ?? '').trim().toLowerCase(), code: first }]);
        }
    } catch (err) {
        console.error('❌ Dictionary lookup for Vietnamese codes failed:', err);
    }

    // (word, part of speech) -> generated code, each asked for once
    const posOf = (i: number) => GENERATED_POS[tags[i] ?? ''] ?? null;
    const needed = new Map<string, { word: string; pos: string | null }>();
    matches.forEach((m, i) => {
        const k = keyOf(m);
        if (k && !saved.has(k)) needed.set(`${k}|${posOf(i) ?? ''}`, { word: k, pos: posOf(i) });
    });
    const made = new Map<string, string | null>();
    if (needed.size) {
        try {
            const codes = await generatedCodes([...needed.values()]);
            [...needed.keys()].forEach((key, i) => made.set(key, codes[i]?.find((c) => c) ?? null));
        } catch (err) {
            console.error('❌ No Vietnamese codes made:', err);
        }
    }

    return matches.map((word, i) => {
        const k = keyOf(word);
        const entries = saved.get(k);
        if (entries) return { word, pos: tags[i] ?? null, code: pickEntry(entries, tags[i] ?? null), from: 'dictionary' };
        return { word, pos: tags[i] ?? null, code: made.get(`${k}|${posOf(i) ?? ''}`) ?? null, from: 'generated' };
    });
}

// The words of a teacher's word field ("apology, photography"), lower case, each once.
export function wordList(text: string | null | undefined): string[] {
    return [...new Set((text ?? '').match(/[A-Za-z']+/g)?.map((w) => w.toLowerCase()) ?? [])];
}

// The stress words' codes for VoiceAnalyzer (it makes none itself): JSON text
// {word: code} for stress_words_viet ('' when none), and where each came from.
// A word's first place in the sentence decides its part of speech; a word with
// no code is left out. Codes teachers typed in older questions (their saved
// stress_words_viet) aren't used.
export async function stressVietCodes(
    sentence: string,
    stressWords: string | null | undefined,
): Promise<{ text: string; sources: Record<string, VietSource> }> {
    const words = wordList(stressWords);
    if (!words.length) return { text: '', sources: {} };
    const codes: Record<string, string> = {};
    const sources: Record<string, VietSource> = {};
    for (const item of await sentenceVietWords(sentence)) {
        const k = keyOf(item.word);
        if (words.includes(k) && !(k in codes) && item.code) {
            codes[k] = item.code;
            sources[k] = item.from;
        }
    }
    return { text: Object.keys(codes).length ? JSON.stringify(codes) : '', sources };
}
