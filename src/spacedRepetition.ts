// SM-2 spaced-repetition scheduling for the vocabulary review (the grade is
// the student's self-rating: 5, 4, 2 or 0, see POST /cards/:id/review). Ported from the Django app (api/spaced_repetition.py) and
// kept identical to it, including where it differs from textbook SM-2:
//   - quality is graded 0..5
//   - the lapse threshold is `quality < 4` (NOT the textbook `< 3`): any grade
//     below 4 resets the interval to 1 day and repetitions to 1 (not 0, so the
//     next good answer gives a 6-day interval).
//   - easiness is adjusted on EVERY grade, lapses included, so hard cards get a
//     lower easiness and their intervals grow more slowly. The interval is
//     computed with the easiness from before this grade.
//   - cards come due at the START of the day in Vietnam time, not at the exact
//     time of day they were last reviewed, so a card due "tomorrow" shows up all
//     of tomorrow.

// The schedule fields of a CardReview that SM-2 reads and changes.
export interface Sm2State {
  easiness: number;
  interval: number; // days
  repetitions: number;
  nextReviewAt: Date | null;
}

// Python's round(): halves go to the even neighbour (round(2.5) = 2), unlike
// Math.round. Used so intervals match the Django app's exactly.
function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

// Updates `review` in place for a grade (`quality`, 0..5) given at `now`.
// Returns true if the card lapsed (quality < 4) and needs more practice.
export function applySm2(review: Sm2State, quality: number, now: Date = new Date()): boolean {
  review.repetitions = (review.repetitions || 0) + 1;

  let interval: number;
  if (review.repetitions === 1) interval = 1;
  else if (review.repetitions === 2) interval = 6;
  else interval = roundHalfEven(review.interval * review.easiness);

  const easiness = review.easiness + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  review.easiness = Math.max(easiness, 1.3);

  if (quality < 4) {
    // Having difficulty recalling: restart the schedule.
    interval = 1;
    review.repetitions = 1;
  }

  review.interval = interval;
  review.nextReviewAt = startOfReviewDay(now, interval);
  return quality < 4;
}

// The students' time zone, whose midnight starts a new review day:
// Asia/Ho_Chi_Minh, a fixed UTC+7 with no daylight saving time.
const REVIEW_TZ_OFFSET_MS = 7 * 60 * 60 * 1000;

// Midnight (Vietnam time) of the day `daysAhead` days after `date`'s Vietnam day.
export function startOfReviewDay(date: Date, daysAhead: number): Date {
  const local = new Date(date.getTime() + REVIEW_TZ_OFFSET_MS); // its UTC fields are the Vietnam date
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + daysAhead);
  return new Date(localMidnight - REVIEW_TZ_OFFSET_MS);
}
