import type { LineSpan, TourStep } from './tour';

export type Resolution =
  | { status: 'ok'; step: TourStep }
  | { status: 'moved'; step: TourStep; delta: number }
  | { status: 'missing'; step: TourStep };

const normalize = (text: string): string => text.trim().replace(/\s+/g, ' ');

function shift(step: TourStep, delta: number): TourStep {
  const by = (n: number): number => n + delta;
  return {
    ...step,
    line: by(step.line),
    endLine: by(step.endLine),
    next: step.next === undefined ? undefined : by(step.next),
    path: step.path?.map(([start, end]): LineSpan => [by(start), by(end)]),
    focus: step.focus?.map(by),
  };
}

/**
 * Checks the step's first line still reads like its anchor. If the code moved, shifts the whole step by the same
 * number of lines, picking the match nearest to where it used to be. Assumes the step's own body kept its shape.
 */
export function resolveStep(step: TourStep, lines: readonly string[]): Resolution {
  if (step.anchor === undefined) {
    return { status: 'ok', step };
  }
  const anchor = normalize(step.anchor);
  const matches = (index: number): boolean => normalize(lines[index] ?? '').startsWith(anchor);

  const original = step.line - 1;
  if (matches(original)) {
    return { status: 'ok', step };
  }

  let best: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (matches(i) && (best === undefined || Math.abs(i - original) < Math.abs(best - original))) {
      best = i;
    }
  }
  if (best === undefined) {
    return { status: 'missing', step };
  }
  const delta = best - original;
  return { status: 'moved', step: shift(step, delta), delta };
}
