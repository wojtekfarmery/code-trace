import * as vscode from 'vscode';
import type { TourStep } from './tour';

type Theme = 'light' | 'dark';
type Rgb = Readonly<Record<Theme, string>>;

// Warm amber: the old yellow range highlight drew the eye well, just at a calmer strength.
const TRAIL: Rgb = { light: '217, 119, 6', dark: '245, 158, 11' };
const HIGHLIGHT: Rgb = { light: '245, 158, 11', dark: '251, 191, 36' };
// What you just came back out of; distinct from the teal of where you're going next.
const RETURNED: Rgb = { light: '220, 38, 38', dark: '248, 113, 113' };
const CALL: Rgb = { light: '20, 184, 166', dark: '45, 212, 191' };

// Light themes need less tint for the same perceived strength.
// key: entry and call lines. focus: lines the description points at. Routine path lines get no tint.
const TINT = {
  key: { light: 0.2, dark: 0.16 },
  focus: { light: 0.09, dark: 0.07 },
} as const satisfies Record<string, Readonly<Record<Theme, number>>>;

const FADE_LEVELS = [0.3, 0.65, 1] as const;
export type FadeLevel = 0 | 1 | 2;
export const FADE_STEPS: readonly FadeLevel[] = [0, 1, 2];

// A tuple, not an array, so indexing with a FadeLevel is known to be defined.
function byLevel<T>(make: (strength: number) => T): readonly [T, T, T] {
  return [make(FADE_LEVELS[0]), make(FADE_LEVELS[1]), make(FADE_LEVELS[2])];
}

const rgba = (rgb: string, alpha: number): string => `rgba(${rgb}, ${alpha})`;

function themed(
  build: (theme: Theme) => vscode.ThemableDecorationRenderOptions,
  shared: vscode.DecorationRenderOptions = {},
): vscode.TextEditorDecorationType {
  return vscode.window.createTextEditorDecorationType({ ...shared, light: build('light'), dark: build('dark') });
}

/** One gutter cell of the trail drawn down the left side of a step. */
type TrailNode =
  | { kind: 'start'; step: number; continues: boolean }
  | { kind: 'run' }
  | { kind: 'skip' }
  | { kind: 'call' }
  | { kind: 'return' }
  | { kind: 'end' };

function trailKey(node: TrailNode, dim: boolean): string {
  const base = node.kind === 'start' ? `start-${node.step}-${node.continues}` : node.kind;
  return dim ? `${base}-dim` : base;
}

// Lines overshoot the 16x16 viewBox so neighbouring gutter cells join into one unbroken line.
function line(rgb: string, from: number, to: number, attrs = 'stroke-width="2.5"'): string {
  return `<line x1="8" y1="${from}" x2="8" y2="${to}" stroke="rgb(${rgb})" ${attrs}/>`;
}

function trailSvg(node: TrailNode, theme: Theme): string {
  const trail = TRAIL[theme];
  switch (node.kind) {
    case 'start':
      return (
        (node.continues ? line(trail, 8, 60) : '') +
        `<circle cx="8" cy="8" r="7" fill="rgb(${trail})"/>` +
        `<text x="8" y="8" dy="0.35em" text-anchor="middle" font-family="-apple-system, 'Segoe UI', sans-serif" ` +
        `font-size="${node.step > 9 ? 7 : 9}" font-weight="700" fill="#fff">${node.step}</text>`
      );
    case 'run':
      return line(trail, -44, 60);
    case 'skip':
      return line(trail, -44, 60, 'stroke-width="1.5" stroke-dasharray="1.5 3" opacity="0.5"');
    case 'call':
      return line(trail, -44, 8) + `<circle cx="8" cy="8" r="5" fill="rgb(${CALL[theme]})"/>`;
    case 'return':
      return (
        line(trail, -44, 8) +
        `<circle cx="8" cy="8" r="6.5" fill="rgb(${trail})"/>` +
        `<text x="8" y="8" dy="0.35em" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">↩</text>`
      );
    case 'end':
      return line(trail, -44, 8) + `<circle cx="8" cy="8" r="3.5" fill="rgb(${trail})"/>`;
    default: {
      const unreachable: never = node;
      return unreachable;
    }
  }
}

// The part of a function you've already been through is drawn faintly.
function trailCell(node: TrailNode, theme: Theme, dim: boolean): string {
  const svg = trailSvg(node, theme);
  return dim ? `<g opacity="0.35">${svg}</g>` : svg;
}

function svgUri(body: string): vscode.Uri {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}</svg>`;
  return vscode.Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

/** Which gutter cell each line of the step gets, from the first line down to the call (or the end of the path). */
function trailFor(step: TourStep, stepNumber: number): Map<number, TrailNode> {
  const onPath = step.path ? pathLines(step) : undefined;
  const last = step.next ?? (onPath ? Math.max(...onPath) : step.endLine);
  const nodes = new Map<number, TrailNode>();
  for (let n = step.line; n <= last; n++) {
    if (n === step.line) {
      nodes.set(n, { kind: 'start', step: stepNumber, continues: last > step.line });
    } else if (n === last) {
      nodes.set(n, { kind: step.next !== undefined ? 'call' : step.resume ? 'return' : 'end' });
    } else {
      nodes.set(n, { kind: !onPath || onPath.has(n) ? 'run' : 'skip' });
    }
  }
  return nodes;
}

function pathLines(step: TourStep): Set<number> {
  const lines = new Set<number>();
  for (const [start, end] of step.path ?? []) {
    for (let n = start; n <= end; n++) {
      lines.add(n);
    }
  }
  return lines;
}

/** The lines inside the step that are not on its path, as [start, end] spans. */
function skippedSpans(step: TourStep): [number, number][] {
  const onPath = pathLines(step);
  const spans: [number, number][] = [];
  for (let n = step.line; n <= step.endLine; n++) {
    if (onPath.has(n)) {
      continue;
    }
    const open = spans.at(-1);
    if (open && open[1] === n - 1) {
      open[1] = n;
    } else {
      spans.push([n, n]);
    }
  }
  return spans;
}

/** Where `callee(` sits on the line: the name on its own, and the callee up to its opening paren. */
function findCall(
  document: vscode.TextDocument,
  lineNumber: number,
  callee: string,
): { name: vscode.Range; head: vscode.Range } | undefined {
  const index = lineNumber - 1;
  const text = document.lineAt(index).text;
  const escaped = callee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?<![\\w$])${escaped}\\s*(?:<[^()]*>)?\\s*\\(`).exec(text);
  if (!match) {
    return undefined;
  }
  const start = match.index;
  const nameStart = start + callee.lastIndexOf('.') + 1;
  return {
    name: new vscode.Range(index, nameStart, index, start + callee.length),
    // Only up to the "(": the arguments can hold other calls, and boxing them made it unclear which one is the hop.
    head: new vscode.Range(index, start, index, start + match[0].length),
  };
}

export interface ScopeFrame {
  /** 0-based, whole lines. */
  range: vscode.Range;
  name: string;
  container: string | undefined;
}

interface Label {
  line: number;
  text: string;
  color: Rgb;
  alpha: number;
}

function nameRange(document: vscode.TextDocument, line: number, name: string): vscode.Range | undefined {
  if (line >= document.lineCount) {
    return undefined;
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`).exec(document.lineAt(line).text);
  return match ? new vscode.Range(line, match.index, line, match.index + name.length) : undefined;
}

export interface Paint {
  step: TourStep;
  stepNumber: number;
  nextLabel: string | undefined;
  /** Set on a step that returns: where control goes back to. */
  returnLabel: string | undefined;
  level: FadeLevel;
  atCall: boolean;
  /** Back in an earlier step's code after a return. */
  revisit: boolean;
  /** On a revisit: the line you drilled down from and are now back at, and what it returned from. */
  returnedAt: number | undefined;
  returnedLabel: string | undefined;
  /** The callee as written on the returned-at line, drawn in red. */
  returnedCall: string | undefined;
  /** The enclosing function from the language server's outline. */
  scope: ScopeFrame | undefined;
}

export class Painter implements vscode.Disposable {
  private readonly keyTint = byLevel((f) =>
    themed((t) => ({ backgroundColor: rgba(HIGHLIGHT[t], TINT.key[t] * f) }), {
      isWholeLine: true,
      overviewRulerLane: vscode.OverviewRulerLane.Full,
      overviewRulerColor: rgba(HIGHLIGHT.light, 0.8),
    }),
  );
  private readonly focusTint = byLevel((f) =>
    themed((t) => ({ backgroundColor: rgba(HIGHLIGHT[t], TINT.focus[t] * f) }), { isWholeLine: true }),
  );
  private readonly skipped = vscode.window.createTextEditorDecorationType({ opacity: '0.3' });
  private readonly returnedName = themed((t) => ({ color: `rgb(${RETURNED[t]})`, backgroundColor: rgba(RETURNED[t], 0.12) }), {
    fontWeight: '700',
    borderRadius: '3px',
  });
  private readonly calleeName = themed((t) => ({ color: `rgb(${CALL[t]})` }), { fontWeight: '700' });
  // Same weight as the red returned-from call, so going in and coming back read as a pair.
  private readonly callBox = themed((t) => ({ color: `rgb(${CALL[t]})`, backgroundColor: rgba(CALL[t], 0.16) }), {
    fontWeight: '700',
    borderRadius: '3px',
  });
  private readonly callLine = themed((t) => ({ backgroundColor: rgba(CALL[t], 0.12) }), { isWholeLine: true });
  private readonly label = vscode.window.createTextEditorDecorationType({});
  // A thin edge down the whole function, so you know which one you're in without tinting hundreds of lines.
  private readonly scopeEdge = themed((t) => ({ borderColor: rgba(HIGHLIGHT[t], 0.55) }), {
    isWholeLine: true,
    borderStyle: 'solid',
    borderWidth: '0 0 0 2px',
  });
  // The signature line of the function you're in, so its name stands out like a heading.
  private readonly scopeHead = themed((t) => ({ backgroundColor: rgba(HIGHLIGHT[t], 0.1) }), { isWholeLine: true });
  private readonly scopeName = themed((t) => ({ color: rgba(TRAIL[t], 1) }), { fontWeight: 'bold' });
  private readonly trailIcons = new Map<string, vscode.TextEditorDecorationType>();

  paint(editor: vscode.TextEditor, paint: Paint | undefined): void {
    for (const type of this.allTypes()) {
      editor.setDecorations(type, []);
    }
    if (!paint) {
      return;
    }

    const { step, level, revisit, returnedAt } = paint;
    const doc = editor.document;
    const lastLine = doc.lineCount - 1;
    const lineRange = (start: number, end: number): vscode.Range => {
      const to = Math.min(end - 1, lastLine);
      return new vscode.Range(Math.min(start - 1, lastLine), 0, to, doc.lineAt(to).text.length);
    };

    const { scope } = paint;
    if (scope) {
      const head = scope.range.start.line;
      editor.setDecorations(this.scopeEdge, [scope.range]);
      editor.setDecorations(this.scopeHead, [new vscode.Range(head, 0, head, 0)]);
      const name = nameRange(editor.document, head, scope.name);
      editor.setDecorations(this.scopeName, name ? [name] : []);
    }

    const iconRanges = new Map<string, { node: TrailNode; dim: boolean; ranges: vscode.Range[] }>();
    const trail = trailFor(step, paint.stepNumber);
    if (returnedAt !== undefined && trail.has(returnedAt)) {
      trail.set(returnedAt, { kind: 'return' });
    }
    for (const [n, original] of trail) {
      if (n - 1 > lastLine) {
        break;
      }
      const node = original;
      // Without a known return point, a revisit fades everything except the call you land on.
      const dim = revisit && (returnedAt === undefined ? node.kind !== 'call' : n < returnedAt);
      const key = trailKey(node, dim);
      const entry = iconRanges.get(key) ?? { node, dim, ranges: [] };
      entry.ranges.push(lineRange(n, n));
      iconRanges.set(key, entry);
    }
    for (const [key, { node, dim, ranges }] of iconRanges) {
      editor.setDecorations(this.trailIcon(key, node, dim), ranges);
    }

    // On a revisit the entry was already seen; only the line you land on matters.
    const keyLines = revisit ? [step.next ?? step.line] : step.next === undefined ? [step.line] : [step.line, step.next];
    const focusLines = [...(step.focus ?? []), ...(returnedAt === undefined ? [] : [returnedAt])];
    editor.setDecorations(this.keyTint[level], keyLines.map((n) => lineRange(n, n)));
    editor.setDecorations(
      this.focusTint[level],
      focusLines.filter((n) => !keyLines.includes(n)).map((n) => lineRange(n, n)),
    );
    const labels: Label[] = [];
    // The signature is often scrolled away (or under sticky scroll, which extensions can't decorate).
    if (scope && step.line - 1 > scope.range.start.line) {
      const where = scope.container ? `${scope.container}.${scope.name}` : scope.name;
      labels.push({ line: step.line, text: `inside ${where}`, color: TRAIL, alpha: 0.75 });
    }
    if (returnedAt !== undefined && paint.returnedLabel) {
      labels.push({ line: returnedAt, text: `↩ returned from ${paint.returnedLabel}`, color: RETURNED, alpha: 0.9 });
    }
    if (step.path) {
      editor.setDecorations(this.skipped, skippedSpans(step).map(([start, end]) => lineRange(start, end)));
    }

    if (step.next === undefined) {
      if (paint.returnLabel) {
        labels.push({ line: Math.max(...trail.keys()), text: `↩ ${paint.returnLabel}`, color: TRAIL, alpha: 0.85 });
      }
      this.setLabels(editor, labels);
      return;
    }
    const back = returnedAt !== undefined && paint.returnedCall ? findCall(doc, returnedAt, paint.returnedCall) : undefined;
    editor.setDecorations(this.returnedName, back ? [back.head] : []);
    const found = step.call ? findCall(doc, step.next, step.call) : undefined;
    if (found) {
      editor.setDecorations(this.calleeName, [found.name]);
      editor.setDecorations(this.callBox, paint.atCall ? [found.head] : []);
    } else if (paint.atCall) {
      editor.setDecorations(this.callLine, [lineRange(step.next, step.next)]);
    }

    labels.push({ line: step.next, text: `→ ${paint.nextLabel ?? 'next step'}`, color: CALL, alpha: paint.atCall ? 1 : 0.7 });
    this.setLabels(editor, labels);
  }

  private setLabels(editor: vscode.TextEditor, labels: readonly Label[]): void {
    const doc = editor.document;
    editor.setDecorations(
      this.label,
      labels.map(({ line, text, color, alpha }) => {
        const end = doc.lineAt(Math.min(line - 1, doc.lineCount - 1)).range.end;
        return {
          range: new vscode.Range(end, end),
          renderOptions: {
            after: { contentText: text, fontStyle: 'italic', margin: '0 0 0 1.5em' },
            light: { after: { color: rgba(color.light, alpha) } },
            dark: { after: { color: rgba(color.dark, alpha) } },
          },
        };
      }),
    );
  }

  dispose(): void {
    for (const type of this.allTypes()) {
      type.dispose();
    }
  }

  private trailIcon(key: string, node: TrailNode, dim: boolean): vscode.TextEditorDecorationType {
    let type = this.trailIcons.get(key);
    if (!type) {
      type = vscode.window.createTextEditorDecorationType({
        gutterIconSize: '100% 100%',
        light: { gutterIconPath: svgUri(trailCell(node, 'light', dim)) },
        dark: { gutterIconPath: svgUri(trailCell(node, 'dark', dim)) },
      });
      this.trailIcons.set(key, type);
    }
    return type;
  }

  private allTypes(): vscode.TextEditorDecorationType[] {
    return [
      ...this.keyTint,
      ...this.focusTint,
      this.skipped,
      this.calleeName,
      this.returnedName,
      this.callBox,
      this.callLine,
      this.label,
      this.scopeEdge,
      this.scopeHead,
      this.scopeName,
      ...this.trailIcons.values(),
    ];
  }
}
