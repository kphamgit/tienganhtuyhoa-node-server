import { Request, Response } from 'express';
import { prisma } from '../prisma.js';
import { applySm2, startOfReviewDay } from '../spacedRepetition.js';
import { senseCard, UNAVAILABLE, VietDictUnavailable } from '../vietDictionary.js';

// The vocabulary review (spaced repetition), self-assessed: the student sees a
// due card's word and definition, then rates how well they recalled it (see
// src/spacedRepetition.ts for the scheduling).

function positiveInt(value: unknown): number | null {
    const n = Number(value);
    return typeof value === 'string' && Number.isInteger(n) && n > 0 ? n : null;
}

const REVIEW_LOG_LIMIT = 500;

// The self-rating buttons' SM-2 grades (POST /cards/:id/review).
const SELF_RATING_QUALITIES = new Set([0, 2, 4, 5]);

export default class CardController {
    // GET /cards/due — the student's due cards: only cards they added to their
    // review (a CardReview exists) whose nextReviewAt is now or past (or unset),
    // each with its definition (the student sees it, then rates their recall
    // with POST /cards/:id/review). An admin may pass ?userId= to see another
    // user's due cards.
    // Response: { dueCards }.
    static async due(req: Request, res: Response): Promise<void> {
        let userId = req.user!.id;
        if (req.query['userId'] !== undefined) {
            if (req.user!.role !== 'admin') {
                res.status(403).send({ message: "Only an admin can see another user's due cards." });
                return;
            }
            const id = positiveInt(req.query['userId']);
            if (!id || !(await prisma.user.findUnique({ where: { id }, select: { id: true } }))) {
                res.status(404).send({ message: 'User not found.' });
                return;
            }
            userId = id;
        }
        const now = new Date();
        const reviews = await prisma.cardReview.findMany({
            where: { userId, OR: [{ nextReviewAt: null }, { nextReviewAt: { lte: now } }] },
            include: { card: true },
            orderBy: { id: 'asc' },
        });
        const dueCards = reviews
            // A card without a definition can't be reviewed; it stays due until one is added.
            .filter((r) => r.card.definition)
            .map(({ card, easiness, interval, repetitions, nextReviewAt }) => ({
                id: card.id,
                text: card.text,
                definition: card.definition,
                partOfSpeech: card.partOfSpeech,
                easiness,
                interval,
                repetitions,
                nextReviewAt,
            }));
        res.json({ dueCards });
    }

    // POST /cards/:id/review { quality } — the student's own rating of how well
    // they recalled the card, after seeing its definition: 5 "I know it very
    // well", 4 "Knew it, but with difficulty", 2 "I vaguely remember it", 0 "I
    // don't know it at all" (SELF_RATING_QUALITIES). Always graded with SM-2,
    // due or not (below 4 is a lapse: the card comes back tomorrow), and logged
    // as "self_rated" (no response time or time limits).
    // Response: { quality, lapsed, intervalDays, nextReviewAt }.
    static async review(req: Request, res: Response): Promise<void> {
        const id = positiveInt(req.params['id']);
        const card = id ? await prisma.card.findUnique({ where: { id } }) : null;
        if (!card) {
            res.status(404).send({ message: 'Card not found.' });
            return;
        }
        const quality = (req.body ?? {})['quality'];
        if (typeof quality !== 'number' || !SELF_RATING_QUALITIES.has(quality)) {
            res.status(400).send({ message: 'quality must be 5, 4, 2 or 0.' });
            return;
        }
        const userId = req.user!.id;
        const review = await prisma.cardReview.upsert({
            where: { userId_cardId: { userId, cardId: card.id } },
            update: {},
            create: { userId, cardId: card.id, easiness: 2.5, interval: 0, repetitions: 0 },
        });
        const lapsed = applySm2(review, quality, new Date());
        await prisma.cardReview.update({
            where: { id: review.id },
            data: {
                easiness: review.easiness,
                interval: review.interval,
                repetitions: review.repetitions,
                nextReviewAt: review.nextReviewAt,
            },
        });
        await prisma.reviewLog.create({
            data: {
                userId,
                cardId: card.id,
                result: 'self_rated',
                latencyMs: 0,
                quality,
                graded: true,
                intervalDays: review.interval,
                easiness: review.easiness,
                timeLimitMs: 0,
                fastAnswerMs: 0,
            },
        });
        res.json({ quality, lapsed, intervalDays: review.interval, nextReviewAt: review.nextReviewAt });
    }

    // POST /cards/from-sense/:senseId/add-to-review — add a dictionary sense's
    // card to the student's review, creating the card from the sense first if
    // there's none yet (text = head word, definition, partOfSpeech = POS name;
    // read from VietDictionary, 503 when it can't be reached).
    // The first review is due at the start of tomorrow; the app also offers the
    // card to rate right away (POST /cards/:id/review), which reschedules it.
    // Repeating it changes nothing. Response: the card plus `created` (whether it
    // was just added to this student's review).
    static async addSenseToReview(req: Request, res: Response): Promise<void> {
        const senseId = positiveInt(req.params['senseId']);
        if (!senseId) {
            res.status(404).send({ message: 'Sense not found.' });
            return;
        }
        let card = await prisma.card.findFirst({ where: { senseId }, orderBy: { id: 'asc' } });
        if (!card) {
            // The sense is in VietDictionary (this server keeps no copy).
            let sense;
            try {
                sense = await senseCard(senseId);
            } catch (err) {
                if (!(err instanceof VietDictUnavailable)) throw err;
                console.error('❌ Reading the sense for a card:', err.message);
                res.status(503).send({ message: UNAVAILABLE });
                return;
            }
            if (!sense) {
                res.status(404).send({ message: 'Sense not found.' });
                return;
            }
            card = await prisma.card.create({
                data: { senseId, text: sense.headWord, definition: sense.definition, partOfSpeech: sense.partOfSpeech },
            });
        }
        const userId = req.user!.id;
        let created = false;
        try {
            await prisma.cardReview.create({
                data: {
                    userId,
                    cardId: card.id,
                    easiness: 2.5,
                    interval: 0,
                    repetitions: 0,
                    nextReviewAt: startOfReviewDay(new Date(), 1), // first quiz tomorrow
                },
            });
            created = true;
        } catch (err) {
            // Already in this student's review (unique userId + cardId): nothing to do.
            if ((err as { code?: string }).code !== 'P2002') throw err;
        }
        const { id, text, definition, partOfSpeech, difficulty } = card;
        res.json({ id, text, definition, partOfSpeech, difficulty, created });
    }

    // GET /cards/review-log?userId=&cardId= — admin only: a student's review
    // answers, newest first (at most REVIEW_LOG_LIMIT), practice included.
    // Response: { entries, limit }.
    static async reviewLog(req: Request, res: Response): Promise<void> {
        if (req.query['userId'] === undefined || req.query['userId'] === '') {
            res.status(400).send({ message: 'userId is required.' });
            return;
        }
        const userId = positiveInt(req.query['userId']);
        const cardId = req.query['cardId'] ? positiveInt(req.query['cardId']) : undefined;
        if (!userId || cardId === null) {
            res.status(400).send({ message: 'userId and cardId must be whole numbers.' });
            return;
        }
        const logs = await prisma.reviewLog.findMany({
            where: { userId, ...(cardId && { cardId }) },
            include: { card: { select: { text: true, partOfSpeech: true, definition: true } } },
            orderBy: [{ answeredAt: 'desc' }, { id: 'desc' }],
            take: REVIEW_LOG_LIMIT,
        });
        const entries = logs.map(({ card, userId: _userId, ...log }) => ({
            ...log,
            text: card.text,
            partOfSpeech: card.partOfSpeech,
            definition: card.definition,
        }));
        res.json({ entries, limit: REVIEW_LOG_LIMIT });
    }
}
