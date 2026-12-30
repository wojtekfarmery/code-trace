import type { Tour, TourStep, Via } from './tour';

export type StopKind = 'body' | 'call' | 'resume';

export interface Stop {
  index: number;
  at: StopKind;
}

/** A call made from a caller's line: where it is, as written, and which step it led into. */
export interface CallSite {
  line: number;
  call: string | undefined;
  /** 0-based index of the step that call went into. */
  step: number;
}

export interface PlannedStop extends Stop {
  /** Step indexes of the functions you are inside, outermost first. */
  stack: readonly number[];
  /** On a resume stop: the call in the caller you originally drilled down from. */
  returnedFrom: CallSite | undefined;
}

const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'await', 'new', 'typeof', 'async']);

/** Whether the step that hands control over waits for this one to finish. */
function waitsFor(via: Via): boolean {
  switch (via) {
    case 'call':
    case 'http':
      return true;
    case 'queue':
    case 'event':
      return false;
    default: {
      const unreachable: never = via;
      return unreachable;
    }
  }
}

/** The function's name, read from the step's anchor line. */
export function functionName(step: TourStep): string | undefined {
  const source = step.anchor ?? '';
  const assigned = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/.exec(source);
  if (assigned?.[1]) {
    return assigned[1];
  }
  for (const match of source.matchAll(/([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*\(/g)) {
    const name = match[1];
    if (name && !NOT_NAMES.has(name)) {
      return name;
    }
  }
  return undefined;
}

/**
 * Every step is one stop. A step that calls into the next one gets a second stop on its call site; a step that
 * returns gets a second stop back in its caller, on the line that then calls the next step.
 */
function stopsFor(tour: Tour): Stop[] {
  return tour.steps.flatMap((step, index): Stop[] => {
    if (!tour.steps[index + 1]) {
      return [{ index, at: 'body' }];
    }
    if (step.next !== undefined) {
      return [
        { index, at: 'body' },
        { index, at: 'call' },
      ];
    }
    if (step.resume) {
      return [
        { index, at: 'body' },
        { index, at: 'resume' },
      ];
    }
    return [{ index, at: 'body' }];
  });
}

/**
 * Walks the stops in order once, so every stop knows its call stack and, after a return, where it came back to —
 * the same answer whether you arrive by ⌃. or by clicking a step in the list.
 */
export function planStops(tour: Tour): PlannedStop[] {
  const planned: PlannedStop[] = [];
  // A caller can drill down several times (call A, come back, call B), so this keeps only its latest call.
  const lastCall = new Map<number, CallSite>();
  let stack: readonly number[] = [];
  let previous: StopKind | undefined;

  for (const stop of stopsFor(tour)) {
    let returnedFrom: CallSite | undefined;
    switch (stop.at) {
      case 'body':
        if (stack.length === 0 || !waitsFor(tour.steps[stop.index]?.via ?? 'call')) {
          // Nothing waits on a queued or event-driven step, so it starts its own branch at the top.
          stack = [stop.index];
        } else if (previous === 'call' || previous === 'resume') {
          stack = [...stack, stop.index];
        } else {
          // A hop that isn't a direct call (event, queue): same depth, different function.
          stack = [...stack.slice(0, -1), stop.index];
        }
        break;
      case 'call': {
        const step = tour.steps[stop.index];
        if (step?.next !== undefined) {
          lastCall.set(stop.index, { line: step.next, call: step.call, step: stop.index + 1 });
        }
        break;
      }
      case 'resume': {
        const resume = tour.steps[stop.index]?.resume;
        if (!resume) {
          break;
        }
        const target = resume.step - 1;
        const depth = stack.lastIndexOf(target);
        stack = depth === -1 ? [target] : stack.slice(0, depth + 1);
        returnedFrom = lastCall.get(target);
        lastCall.set(target, { line: resume.line, call: resume.call, step: stop.index + 1 });
        break;
      }
      default: {
        const unreachable: never = stop.at;
        return unreachable;
      }
    }
    planned.push({ ...stop, stack, returnedFrom });
    previous = stop.at;
  }
  return planned;
}
