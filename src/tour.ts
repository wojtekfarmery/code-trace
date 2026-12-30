import { readFile } from 'node:fs/promises';

export type LineSpan = readonly [start: number, end: number];

/** Where control goes back to after this step returns: a line in an earlier step that then calls the next step. */
export interface Resume {
  /** 1-based number of the earlier step. */
  step: number;
  line: number;
  call: string | undefined;
}

const VIAS = ['call', 'http', 'queue', 'event'] as const;

/**
 * How control reached this step. `call` and `http` wait for the step to finish, so it nests under its caller;
 * `queue` and `event` hand off and move on, so the step starts a new branch.
 */
export type Via = (typeof VIAS)[number];

function isVia(value: unknown): value is Via {
  return VIAS.some((via) => via === value);
}

export interface TourStep {
  uri: string;
  line: number;
  endLine: number;
  title: string | undefined;
  description: string;
  /** Lines that run in this tour's scenario; everything else in line..endLine fades out. */
  path: readonly LineSpan[] | undefined;
  /** The call site that leads into the next step. */
  next: number | undefined;
  /** The callee as written on the `next` line, e.g. `loadTour` or `player.start`. */
  call: string | undefined;
  /** Lines the description talks about; tinted lightly between the routine path and the entry/call lines. */
  focus: readonly number[] | undefined;
  /** The trimmed text of `line` when the tour was written, used to find the step again if the code moves. */
  anchor: string | undefined;
  resume: Resume | undefined;
  /** A small detour (parsing, a lookup, a guard) drawn lighter in the step list. */
  minor: boolean;
  via: Via;
}

type NonEmpty<T> = readonly [T, ...T[]];

export interface Tour {
  title: string;
  description: string | undefined;
  steps: NonEmpty<TourStep>;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

// Array.isArray alone narrows to any[]; this guard narrows to number[] so no `any` leaks into TourStep.
function isLineList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isPositiveInt);
}

function parseSpan(raw: unknown, where: string): LineSpan {
  if (isPositiveInt(raw)) {
    return [raw, raw];
  }
  if (Array.isArray(raw) && raw.length === 2) {
    const [start, end]: unknown[] = raw;
    if (isPositiveInt(start) && isPositiveInt(end) && start <= end) {
      return [start, end];
    }
  }
  throw new Error(`${where}: each "path" entry must be a line or a [start, end] pair`);
}

function parseResume(raw: unknown, where: string): Resume | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isObject(raw) || !isPositiveInt(raw.step) || !isPositiveInt(raw.line)) {
    throw new Error(`${where}: "resume" needs a "step" number and a "line"`);
  }
  return { step: raw.step, line: raw.line, call: optionalString(raw.call) };
}

// "resume" points at another step, so it can only be checked once every step is parsed.
function checkResume(steps: readonly TourStep[]): void {
  steps.forEach((step, index) => {
    if (!step.resume) {
      return;
    }
    const target = steps[step.resume.step - 1];
    const where = `step ${index + 1}`;
    if (!target || step.resume.step - 1 >= index) {
      throw new Error(`${where}: "resume.step" must be an earlier step`);
    }
    if (step.resume.line < target.line || step.resume.line > target.endLine) {
      throw new Error(`${where}: "resume.line" must be inside step ${step.resume.step} (${target.line}-${target.endLine})`);
    }
  });
}

function parseStep(raw: unknown, index: number): TourStep {
  const where = `step ${index + 1}`;
  if (!isObject(raw)) {
    throw new Error(`${where} is not an object`);
  }
  const { uri, line, endLine, title, description, path, next, call, focus, anchor, resume, minor, via } = raw;
  if (typeof uri !== 'string') {
    throw new Error(`${where} needs a "uri" string`);
  }
  if (!isPositiveInt(line)) {
    throw new Error(`${where} needs a 1-based "line"`);
  }
  if (endLine !== undefined && (!isPositiveInt(endLine) || endLine < line)) {
    throw new Error(`${where} has an "endLine" before its "line"`);
  }
  const last = endLine ?? line;
  const inStep = (n: number): boolean => n >= line && n <= last;

  if (path !== undefined && !Array.isArray(path)) {
    throw new Error(`${where}: "path" must be an array`);
  }
  const spans = path?.map((span) => parseSpan(span, where));
  if (spans?.some(([start, end]) => !inStep(start) || !inStep(end))) {
    throw new Error(`${where}: "path" goes outside lines ${line}-${last}`);
  }

  if (next !== undefined && (!isPositiveInt(next) || !inStep(next))) {
    throw new Error(`${where}: "next" must be a line inside ${line}-${last}`);
  }

  if (focus !== undefined && (!isLineList(focus) || !focus.every(inStep))) {
    throw new Error(`${where}: "focus" must be lines inside ${line}-${last}`);
  }

  if (via !== undefined && !isVia(via)) {
    throw new Error(`${where}: "via" must be one of ${VIAS.join(', ')}`);
  }

  if (next !== undefined && resume !== undefined) {
    throw new Error(`${where}: use "next" when this step calls onward, "resume" when it returns — not both`);
  }

  return {
    uri,
    line,
    endLine: last,
    title: optionalString(title),
    description: optionalString(description) ?? '',
    path: spans,
    next,
    call: optionalString(call),
    focus,
    anchor: optionalString(anchor),
    resume: parseResume(resume, where),
    minor: minor === true,
    via: via ?? 'call',
  };
}

export function parseTour(raw: unknown): Tour {
  if (!isObject(raw) || !Array.isArray(raw.steps)) {
    throw new Error('tour needs a "steps" array');
  }
  const [first, ...rest] = raw.steps.map(parseStep);
  if (!first) {
    throw new Error('tour has no steps');
  }
  checkResume([first, ...rest]);
  return {
    title: optionalString(raw.title) ?? 'Untitled tour',
    description: optionalString(raw.description),
    steps: [first, ...rest],
  };
}

export async function loadTour(path: string): Promise<Tour> {
  return parseTour(JSON.parse(await readFile(path, 'utf8')));
}
