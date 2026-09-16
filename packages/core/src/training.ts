/**
 * Training vs non-training — a documented rule, not a fact from the data.
 *
 * Evidence from the 2026 season (2,155 flights) that shaped it:
 * - `is_fis` ("flight instructor sailplane") is true on 475 flights; 474 have a P2, none are on
 *   single-seat gliders or the tug, and on 423 the P1 is on the instructor roster. It reads as
 *   "instructional flight, instructor as P1".
 * - gliding.app's own `is_training` is true on 49 flights, all of them also `is_fis`.
 * - 205 two-seat flights have a rostered instructor as P1 and a P2 but no `is_fis`: plausibly
 *   trial lessons or unflagged instruction. These get a low-confidence verdict.
 *
 * The verdict carries its confidence so the UI never presents a guess as fact, and a human
 * override (`flight.is_training_override`) always wins over it.
 */

export type TrainingConfidence = 'high' | 'medium' | 'low';

export interface TrainingInput {
  aircraftClass: 'glider' | 'tug' | 'motorglider' | null;
  /** Seat count from the curated fleet table or a type rule; null when the aircraft is unknown. */
  seats: number | null;
  /** Normalised launch method (`tug-tow` for the tug's own towing flights). */
  launchMethod: string | null;
  isFis: boolean | null;
  apiIsTraining: boolean | null;
  hasP2: boolean;
  p1IsInstructor: boolean;
  p2IsInstructor: boolean;
  /** P2 resolved to a club account (a member rather than a guest). */
  p2IsMember: boolean;
}

export interface TrainingVerdict {
  isTraining: boolean;
  confidence: TrainingConfidence;
  reason: string;
}

export function classifyTraining(i: TrainingInput): TrainingVerdict {
  if (i.aircraftClass === 'tug' || i.launchMethod === 'tug-tow') {
    return { isTraining: false, confidence: 'high', reason: 'tug flight' };
  }

  const seatsKnown = i.seats !== null;
  // With an unknown aircraft, nothing better than medium confidence is justified.
  const cap = (c: TrainingConfidence): TrainingConfidence =>
    !seatsKnown && c === 'high' ? 'medium' : c;
  const flagged = i.isFis === true || i.apiIsTraining === true;

  if (i.seats === 1) {
    return flagged
      ? {
          isTraining: false,
          confidence: 'low',
          reason: 'flagged instructional, but the aircraft is a single-seater',
        }
      : { isTraining: false, confidence: 'high', reason: 'single-seat aircraft' };
  }

  if (!i.hasP2) {
    return flagged
      ? {
          isTraining: false,
          confidence: 'low',
          reason: 'flagged instructional, but no second occupant recorded',
        }
      : { isTraining: false, confidence: cap('high'), reason: 'flown solo' };
  }

  const instructorAboard = i.p1IsInstructor || i.p2IsInstructor;
  if (i.isFis === true) {
    return instructorAboard
      ? {
          isTraining: true,
          confidence: cap('high'),
          reason: 'flagged instructional (is_fis) with a rostered instructor aboard',
        }
      : {
          isTraining: true,
          confidence: 'medium',
          reason: 'flagged instructional (is_fis); no instructor on the roster aboard',
        };
  }
  if (i.apiIsTraining === true) {
    return {
      isTraining: true,
      confidence: 'medium',
      reason: 'gliding.app training flag set without is_fis',
    };
  }
  if (i.p1IsInstructor) {
    return i.p2IsMember
      ? {
          isTraining: true,
          confidence: 'medium',
          reason: 'rostered instructor as P1 with a member as P2, not flagged',
        }
      : {
          isTraining: true,
          confidence: 'low',
          reason: 'rostered instructor as P1 with a non-member P2 — possibly a trial lesson',
        };
  }
  return {
    isTraining: false,
    confidence: 'medium',
    reason: i.p2IsInstructor
      ? 'instructor as P2 only, not flagged'
      : 'two pilots, no instructor, not flagged',
  };
}
