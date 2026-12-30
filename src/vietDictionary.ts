// The VietDictionary service (its own repository, ~/Desktop/VietDictionary, on
// Heroku): the dictionary and English pronunciation for Vietnamese learners,
// as the Django app's english/vietdict.py calls it. Since 2026-12-30 it holds
// the dictionary (Django's copy was dropped) and makes the Vietnamese
// pronunciation codes (VoiceAnalyzer makes none). This server reads the
// dictionary from it; it keeps no copy.
//   VIETDICT_URL      its base URL (not set: every call throws VietDictUnavailable)
//   VIETDICT_API_KEY  sent as X-API-Key
// No fallback: when it can't be reached, VietDictUnavailable is thrown and each
// caller decides what to show.

const TIMEOUT_MS = 5_000;
const BATCH = 1000; // the service's limit per /v1/words request

export class VietDictUnavailable extends Error {}

// What the apps are told when the service can't be reached.
export const UNAVAILABLE = 'The dictionary service (VietDictionary) is unavailable. Try again in a moment.';

// The service's status and JSON body, errors included. Throws
// VietDictUnavailable when it can't be reached, refuses the key, or answers
// with something that isn't JSON (e.g. Heroku's error page).
async function request<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: { body?: unknown; query?: Record<string, string> } = {},
): Promise<{ status: number; data: T }> {
    const base = (process.env['VIETDICT_URL'] ?? '').replace(/\/+$/, '');
    if (!base) throw new VietDictUnavailable("VIETDICT_URL isn't set.");
    const query = opts.query ? `?${new URLSearchParams(opts.query)}` : '';
    let res: Response;
    try {
        res = await fetch(`${base}${path}${query}`, {
            method,
            ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
            headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env['VIETDICT_API_KEY'] ?? '' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (err) {
        throw new VietDictUnavailable(`VietDictionary can't be reached: ${String(err)}`);
    }
    if (res.status === 401) throw new VietDictUnavailable('VietDictionary refused the key (VIETDICT_API_KEY).');
    const data = (await res.json().catch(() => undefined)) as T | undefined;
    if (data === undefined) throw new VietDictUnavailable(`VietDictionary ${path} answered ${res.status} without JSON.`);
    return { status: res.status, data };
}

// As request, but any status other than 200 is a VietDictUnavailable too.
async function ok<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const { status, data } = await request<T>(method, path, { body });
    if (status !== 200) throw new VietDictUnavailable(`VietDictionary ${path} failed (${status}).`);
    return data;
}

// The saved viet_pron_code of each word's dictionary entries:
// [head word, source, part-of-speech name, saved code (JSON text), id] rows.
export type SavedCodeRow = [string, string, string | null, string | null, number];

export async function savedCodes(words: string[]): Promise<SavedCodeRow[]> {
    if (!words.length) return [];
    const data = await ok<{ rows?: SavedCodeRow[] }>('POST', '/v1/saved-codes', { words });
    if (!Array.isArray(data.rows)) throw new VietDictUnavailable('VietDictionary saved codes: no rows.');
    return data.rows;
}

// The fields VietDictionary works out for each (word, part of speech or null),
// in the same order: e.g. include ["viet"] → [{ viet: [...] }, ...].
async function words(items: { word: string; pos: string | null }[], include: string[]): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < items.length; i += BATCH) {
        const batch = items.slice(i, i + BATCH);
        const data = await ok<{ words?: Record<string, unknown>[] }>('POST', '/v1/words', { words: batch, include });
        if (!Array.isArray(data.words) || data.words.length !== batch.length) {
            throw new VietDictUnavailable('VietDictionary answered for a different number of words.');
        }
        out.push(...data.words);
    }
    return out;
}

// The Vietnamese pronunciation code alternatives made for each (word, part of
// speech or null), in the same order ([] when CMU doesn't have the word).
export async function generatedCodes(items: { word: string; pos: string | null }[]): Promise<string[][]> {
    return (await words(items, ['viet'])).map((w) =>
        Array.isArray(w['viet']) ? w['viet'].filter((c): c is string => typeof c === 'string') : [],
    );
}

// Each word's corrected hyphenation: the Moby list, else pyphen corrected to
// the CMU syllable count; two variants as "pres-ent / pre-sent". '' when none.
export async function correctedHyphenations(list: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(list.filter(Boolean))];
    if (!unique.length) return new Map();
    const found = await words(unique.map((word) => ({ word, pos: null })), ['corrected_hyphenation']);
    return new Map(unique.map((w, i) => [w, typeof found[i]?.['corrected_hyphenation'] === 'string' ? (found[i]!['corrected_hyphenation'] as string) : '']));
}

// A word's entries from one source, as VietDictionary stores them (snake_case
// fields, see its dictionary/serializers.py); [] when it has none.
export async function entries(word: string, source: string): Promise<Record<string, unknown>[]> {
    const { status, data } = await request<unknown>('GET', '/v1/entries', { query: { word, source } });
    if (status === 404) return [];
    if (status !== 200 || !Array.isArray(data)) throw new VietDictUnavailable(`VietDictionary entries failed (${status}).`);
    return data as Record<string, unknown>[];
}

// What a review card is made from: the sense's head word, definition and part
// of speech; null when there's no such sense.
export async function senseCard(
    senseId: number,
): Promise<{ headWord: string; definition: string; partOfSpeech: string } | null> {
    const { status, data } = await request<Record<string, unknown>>('GET', `/v1/senses/${senseId}/card`);
    if (status === 404) return null;
    if (status !== 200) throw new VietDictUnavailable(`VietDictionary sense card failed (${status}).`);
    return {
        headWord: String(data['head_word'] ?? ''),
        definition: String(data['definition'] ?? ''),
        partOfSpeech: String(data['part_of_speech'] ?? ''),
    };
}
