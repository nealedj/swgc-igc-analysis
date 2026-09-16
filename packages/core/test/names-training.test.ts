import { describe, expect, it } from 'vitest';
import { normaliseName, normaliseRegistration, normaliseType } from '../src/names.ts';
import { classifyTraining, type TrainingInput } from '../src/training.ts';

describe('normaliseRegistration', () => {
  it.each([
    ['G-VENC', 'G-VENC'],
    ['G VENC', 'G-VENC'],
    ['G - CFWB', 'G-CFWB'],
    ['g-cfwb', 'G-CFWB'],
    ['GCFWB', 'G-CFWB'],
    ['  G-DDVY ', 'G-DDVY'],
    ['904', '904'],
    ['LRT', 'LRT'],
    ['VH-DD', 'VH-DD'],
    ['', ''],
    [null, ''],
  ])('%j → %j', (raw, expected) => {
    expect(normaliseRegistration(raw)).toBe(expected);
  });
});

describe('normaliseName', () => {
  it('strips case, diacritics and stray punctuation but keeps hyphens and apostrophes', () => {
    expect(normaliseName("  Renée  O'Brien-Smith ")).toBe("renee o'brien-smith");
    expect(normaliseName('DAVID NEALE')).toBe('david neale');
    expect(normaliseName('Neale, David (FI)')).toBe('neale david fi');
    expect(normaliseName(undefined)).toBe('');
  });
});

describe('normaliseType', () => {
  it('reduces free-text types to lowercase alphanumerics', () => {
    expect(normaliseType('AS - K13')).toBe('ask13');
    expect(normaliseType('Discus bT')).toBe('discusbt');
    expect(normaliseType('Slingsby T45  Swallow')).toBe('slingsbyt45swallow');
  });
});

describe('classifyTraining', () => {
  const dual: TrainingInput = {
    aircraftClass: 'glider',
    seats: 2,
    launchMethod: 'winch',
    isFis: true,
    apiIsTraining: false,
    hasP2: true,
    p1IsInstructor: true,
    p2IsInstructor: false,
    p2IsMember: true,
  };

  it('is confident about flagged dual instruction with a rostered instructor', () => {
    expect(classifyTraining(dual)).toMatchObject({ isTraining: true, confidence: 'high' });
  });

  it('lowers confidence when the instructor is not on the roster', () => {
    expect(classifyTraining({ ...dual, p1IsInstructor: false })).toMatchObject({
      isTraining: true,
      confidence: 'medium',
    });
  });

  it('never calls a tug flight training', () => {
    expect(classifyTraining({ ...dual, aircraftClass: 'tug', seats: 1 })).toMatchObject({
      isTraining: false,
      confidence: 'high',
    });
    expect(classifyTraining({ ...dual, launchMethod: 'tug-tow' })).toMatchObject({
      isTraining: false,
    });
  });

  it('treats single-seat flights as non-training, doubting contradictory flags', () => {
    expect(classifyTraining({ ...dual, seats: 1, hasP2: false, isFis: false })).toMatchObject({
      isTraining: false,
      confidence: 'high',
    });
    expect(classifyTraining({ ...dual, seats: 1, hasP2: false })).toMatchObject({
      isTraining: false,
      confidence: 'low',
    });
  });

  it('treats a two-seater flown solo as non-training', () => {
    expect(
      classifyTraining({ ...dual, hasP2: false, isFis: false, p1IsInstructor: false }),
    ).toMatchObject({
      isTraining: false,
      confidence: 'high',
    });
  });

  it('marks unflagged instructor-with-P2 flights as training with reduced confidence', () => {
    expect(classifyTraining({ ...dual, isFis: false })).toMatchObject({
      isTraining: true,
      confidence: 'medium',
    });
    expect(classifyTraining({ ...dual, isFis: false, p2IsMember: false })).toMatchObject({
      isTraining: true,
      confidence: 'low',
    });
  });

  it('uses the API training flag as a medium-confidence signal', () => {
    expect(
      classifyTraining({ ...dual, isFis: false, apiIsTraining: true, p1IsInstructor: false }),
    ).toMatchObject({
      isTraining: true,
      confidence: 'medium',
    });
  });

  it('calls two non-instructors unflagged non-training at medium confidence', () => {
    expect(classifyTraining({ ...dual, isFis: false, p1IsInstructor: false })).toMatchObject({
      isTraining: false,
      confidence: 'medium',
    });
  });

  it('caps confidence for unknown aircraft', () => {
    expect(classifyTraining({ ...dual, aircraftClass: null, seats: null })).toMatchObject({
      isTraining: true,
      confidence: 'medium',
    });
  });
});
