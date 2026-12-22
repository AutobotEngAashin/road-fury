import type { TrackId } from './types';

interface Wave {
  amp: number;
  freq: number;
  phase: number;
}

interface TrackSplineProfile {
  curves: Wave[];
  hills: Wave[];
}

const SPLINES: Record<TrackId, TrackSplineProfile> = {
  pacific_coast: {
    curves: [
      { amp: 28, freq: 0.0042, phase: 0.4 },
      { amp: 14, freq: 0.0095, phase: 1.7 },
    ],
    hills: [
      { amp: 7.5, freq: 0.0052, phase: 0.2 },
      { amp: 3.2, freq: 0.0118, phase: 2.1 },
    ],
  },
  alpine_ridge: {
    curves: [
      { amp: 34, freq: 0.0054, phase: 1.1 },
      { amp: 18, freq: 0.0112, phase: 0.3 },
    ],
    hills: [
      { amp: 11.5, freq: 0.0061, phase: 0.8 },
      { amp: 4.5, freq: 0.0135, phase: 2.6 },
    ],
  },
  redline_dusk: {
    curves: [
      { amp: 30, freq: 0.0048, phase: 2.0 },
      { amp: 16, freq: 0.0104, phase: 0.9 },
    ],
    hills: [
      { amp: 9.0, freq: 0.0058, phase: 1.5 },
      { amp: 3.8, freq: 0.0124, phase: 0.5 },
    ],
  },
};

function evalSum(waves: Wave[], s: number): number {
  let v = 0;
  for (const w of waves) v += w.amp * Math.sin(s * w.freq + w.phase);
  return v;
}

function evalDeriv(waves: Wave[], s: number): number {
  let d = 0;
  for (const w of waves) d += w.amp * w.freq * Math.cos(s * w.freq + w.phase);
  return d;
}

function evalSecondDeriv(waves: Wave[], s: number): number {
  let d2 = 0;
  for (const w of waves) d2 -= w.amp * w.freq * w.freq * Math.sin(s * w.freq + w.phase);
  return d2;
}

/**
 * Returns local 3D curve & elevation displacement relative to a reference track distance `refS`.
 * At `relForwardM = 0`, both offsetX and tangent slope d(offsetX)/dz are identically 0,
 * so the bike rides aligned with -Z while the highway visibly curves left/right and crests hills ahead!
 */
export function sampleRelativeTrack(
  trackId: TrackId,
  refS: number,
  relForwardM: number
): { offsetX: number; offsetY: number; slopeY: number; curvature: number } {
  const prof = SPLINES[trackId] ?? SPLINES.pacific_coast;
  const s = refS + relForwardM;
  const x0 = evalSum(prof.curves, refS);
  const dx0 = evalDeriv(prof.curves, refS);
  const xS = evalSum(prof.curves, s);
  const offsetX = xS - x0 - dx0 * relForwardM;

  const y0 = evalSum(prof.hills, refS);
  const yS = evalSum(prof.hills, s);
  const offsetY = yS - y0;
  const slopeY = evalDeriv(prof.hills, s);
  const curvature = evalSecondDeriv(prof.curves, s);

  return { offsetX, offsetY, slopeY, curvature };
}

export function sampleCurvatureAt(trackId: TrackId, s: number): number {
  const prof = SPLINES[trackId] ?? SPLINES.pacific_coast;
  return evalSecondDeriv(prof.curves, s);
}
