import { Request, Response } from 'express';
import { prisma } from '../prisma.js';
import { entries as vietEntries, UNAVAILABLE, VietDictUnavailable } from '../vietDictionary.js';

export default class DictionaryController {
    // GET /dictionary/entries?word=…&source=… — the entries for a word from one
    // source (e.g. "ho-ngoc-duc-stardict"), from VietDictionary (it holds the
    // dictionary; this server keeps no copy), with their parts of speech, senses
    // (and examples) and idioms in order, in the field names the apps read
    // (headWord, partOfSpeeches, ...); [] when there's none. Each sense also says
    // whether a review card exists for it (`cardId`, or null) and whether the
    // signed-in user has that card in their review (`inReview`).
    // 503 when VietDictionary can't be reached.
    static async lookup(req: Request, res: Response): Promise<void> {
        const word = typeof req.query['word'] === 'string' ? req.query['word'].trim() : '';
        const source = typeof req.query['source'] === 'string' ? req.query['source'].trim() : '';
        if (!word || !source) {
            res.status(400).send({ message: 'word and source are required.' });
            return;
        }
        let entries;
        try {
            entries = (await vietEntries(word, source)).map(entryOf);
        } catch (err) {
            if (!(err instanceof VietDictUnavailable)) throw err;
            console.error('❌ Dictionary lookup:', err.message);
            res.status(503).send({ message: UNAVAILABLE });
            return;
        }

        const senseIds = entries.flatMap((e) => e.partOfSpeeches.flatMap((p) => p.senses.map((s) => s.id)));
        const cards = await prisma.card.findMany({
            where: { senseId: { in: senseIds } },
            select: { id: true, senseId: true, reviews: { where: { userId: req.user!.id }, select: { id: true } } },
            orderBy: { id: 'asc' },
        });
        const cardFor = new Map<number, number>(); // sense id → its (first) card's id
        const inReview = new Set<number>(); // sense ids with a card in this user's review
        for (const card of cards) {
            if (!cardFor.has(card.senseId!)) cardFor.set(card.senseId!, card.id);
            if (card.reviews.length) inReview.add(card.senseId!);
        }
        res.json(
            entries.map((e) => ({
                ...e,
                partOfSpeeches: e.partOfSpeeches.map((p) => ({
                    ...p,
                    senses: p.senses.map((s) => ({ ...s, cardId: cardFor.get(s.id) ?? null, inReview: inReview.has(s.id) })),
                })),
            })),
        );
    }
}

// VietDictionary's entry (snake_case) in the fields this server answered with
// when it kept a copy (Prisma's names). The entry's id is its parts of
// speech's dict_entry_id (VietDictionary doesn't send it on the entry);
// defTranslation is always null (VietDictionary doesn't send it; no sense has
// one). Lists in order: senses by number, examples by number, else by id.
type Raw = Record<string, unknown>;
const list = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v) || 0);
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const byNumber = (key: string) => (a: Raw, b: Raw) => num(a[key]) - num(b[key]) || num(a['id']) - num(b['id']);

function entryOf(e: Raw) {
    const poses = list(e['part_of_speeches']).sort((a, b) => num(a['id']) - num(b['id']));
    return {
        id: poses.length ? num(poses[0]!['dict_entry_id']) : null,
        headWord: String(e['head_word'] ?? ''),
        hyphenated: String(e['hyphenated'] ?? ''),
        source: text(e['source']),
        partOfSpeeches: poses.map((p) => ({
            id: num(p['id']),
            dictEntryId: num(p['dict_entry_id']),
            name: String(p['name'] ?? ''),
            pronCode: text(p['pron_code']),
            amevarPron: text(p['amevar_pron']),
            vietPronCode: text(p['viet_pron_code']),
            vietPronCodeStandard: text(p['viet_pron_code_standard']),
            vietPronRegionalVariant: String(p['viet_pron_regional_variant'] ?? ''),
            frequency: text(p['frequency']),
            grammar: text(p['grammar']),
            videoUrl: text(p['video_url']),
            audioBlob: String(p['audio_blob'] ?? ''),
            senses: list(p['senses']).sort(byNumber('sense_number')).map((s) => ({
                id: num(s['id']),
                posId: num(s['pos_id']),
                senseNumber: num(s['sense_number']),
                definition: text(s['definition']),
                defTranslation: null as string | null,
                crossReference: text(s['cross_reference']),
                grammar: text(s['grammar']),
                relatedWords: text(s['related_words']),
                examples: list(s['examples']).sort(byNumber('example_number')).map((x) => ({
                    id: num(x['id']),
                    senseId: num(x['sense_id']),
                    exampleNumber: num(x['example_number']),
                    difficultyLevel: num(x['difficulty_level']),
                    sentence: text(x['sentence']),
                    translation: text(x['translation']),
                    grammarPoint: text(x['grammar_point']),
                })),
            })),
            idioms: list(p['idioms']).sort((a, b) => num(a['id']) - num(b['id'])).map((i) => ({
                id: num(i['id']),
                posId: num(i['pos_id']),
                phrase: text(i['phrase']),
                translation: text(i['translation']),
            })),
        })),
    };
}
