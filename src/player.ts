import * as vscode from 'vscode';
import { resolveStep, type Resolution } from './anchor';
import { FADE_STEPS, Painter, type FadeLevel, type Paint, type ScopeFrame } from './decorations';
import { isPanelMessage, renderPanel, stepLabel, type PanelView } from './panel';
import { functionName, planStops, type PlannedStop, type Stop } from './plan';
import { repoName } from './repo';
import { locate } from './symbols';
import type { Tour, TourStep } from './tour';

const ACTIVE_CONTEXT = 'followTheCode.active';
// Above this many lines, centring would push the start of the function off screen.
const CENTER_MAX_LINES = 20;
const FADE_STEP_MS = 110;
const SCROLL_FRAMES = 24;
const SCROLL_FRAME_MS = 20;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** Line the editor should have at the top so `range` sits where revealRange would put it. */
function targetTopLine(range: vscode.Range, viewportHeight: number): number {
  const span = range.end.line - range.start.line;
  const top = span > CENTER_MAX_LINES ? range.start.line - 2 : (range.start.line + range.end.line - viewportHeight) / 2;
  return Math.max(0, Math.round(top));
}

// VS Code only scrolls extensions by whole lines, so this steps line by line with easing.
async function smoothScroll(editor: vscode.TextEditor, range: vscode.Range, isCurrent: () => boolean): Promise<void> {
  const viewport = editor.visibleRanges[0];
  if (!viewport) {
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    return;
  }
  if (viewport.contains(range)) {
    return;
  }
  const from = viewport.start.line;
  const to = targetTopLine(range, viewport.end.line - viewport.start.line);
  const frames = Math.min(SCROLL_FRAMES, Math.abs(to - from));
  for (let frame = 1; frame <= frames; frame++) {
    if (!isCurrent()) {
      return;
    }
    const top = Math.round(from + (to - from) * easeInOutCubic(frame / frames));
    editor.revealRange(new vscode.Range(top, 0, top, 0), vscode.TextEditorRevealType.AtTop);
    await sleep(SCROLL_FRAME_MS);
  }
}

/** Which step's code is on screen for a stop: its own, or for a resume stop, the earlier step it returns to. */
function shownIndexFor(tour: Tour, stop: Stop): number | undefined {
  switch (stop.at) {
    case 'body':
    case 'call':
      return stop.index;
    case 'resume': {
      const resume = tour.steps[stop.index]?.resume;
      return resume ? resume.step - 1 : undefined;
    }
    default: {
      const unreachable: never = stop.at;
      return unreachable;
    }
  }
}

/** The step as it should be drawn for this stop, and the call line to land on, if any. */
function framingFor(stop: Stop, planned: TourStep, resolution: Resolution): { step: TourStep; callLine: number | undefined } {
  switch (stop.at) {
    case 'body':
      return { step: resolution.step, callLine: undefined };
    case 'call':
      return { step: resolution.step, callLine: resolution.step.next };
    case 'resume': {
      // The resume line belongs to the earlier step, so it moves with that step's code.
      const delta = resolution.status === 'moved' ? resolution.delta : 0;
      const line = (planned.resume?.line ?? resolution.step.line) + delta;
      return {
        step: { ...resolution.step, next: line, call: planned.resume?.call, focus: undefined, resume: undefined },
        callLine: line,
      };
    }
    default: {
      const unreachable: never = stop.at;
      return unreachable;
    }
  }
}

function lineSpan(document: vscode.TextDocument, start: number, end: number): vscode.Range {
  const last = document.lineCount - 1;
  return new vscode.Range(Math.min(start - 1, last), 0, Math.min(end - 1, last), 0);
}

interface Session {
  tour: Tour;
  stops: PlannedStop[];
  /** Call depth of each step, from the stack at its body stop. */
  depths: readonly number[];
  /** Class or namespace each step's function lives in, filled in once the outlines load. */
  containers: readonly (string | undefined)[];
  repos: readonly (string | undefined)[];
  view: PanelView | undefined;
  position: number;
  panel: vscode.WebviewPanel;
  paint: (Paint & { uri: string }) | undefined;
  // Bumped on every navigation so a slower, older animation stops when a newer one starts.
  navigation: number;
}

export class TourPlayer implements vscode.Disposable {
  private session: Session | undefined;
  private readonly painter = new Painter();
  private readonly editorWatcher = vscode.window.onDidChangeVisibleTextEditors(() => this.repaint());

  async start(tour: Tour): Promise<void> {
    this.end();
    const panel = vscode.window.createWebviewPanel(
      'followTheCode.tour',
      tour.title,
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: true },
      { enableScripts: true },
    );
    const stops = planStops(tour);
    const depths = tour.steps.map((_, index) => {
      const body = stops.find((stop) => stop.index === index && stop.at === 'body');
      return body ? body.stack.length - 1 : 0;
    });
    const session: Session = {
      tour,
      stops,
      depths,
      containers: [],
      repos: [],
      view: undefined,
      position: 0,
      panel,
      paint: undefined,
      navigation: 0,
    };
    this.session = session;
    void this.loadContainers(session);
    void this.loadRepos(session);

    panel.onDidDispose(() => {
      if (this.session === session) {
        this.session = undefined;
        this.repaint();
        void vscode.commands.executeCommand('setContext', ACTIVE_CONTEXT, false);
      }
    });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (!isPanelMessage(message)) {
        return;
      }
      if (message.type === 'next') {
        void this.next();
      } else if (message.type === 'prev') {
        void this.previous();
      } else {
        void this.goToStep(message.index);
      }
    });

    await vscode.commands.executeCommand('setContext', ACTIVE_CONTEXT, true);
    await this.goTo(0);
  }

  next(): Promise<void> {
    return this.session ? this.goTo(this.session.position + 1) : Promise.resolve();
  }

  previous(): Promise<void> {
    return this.session ? this.goTo(this.session.position - 1) : Promise.resolve();
  }

  end(): void {
    this.session?.panel.dispose();
  }

  dispose(): void {
    this.end();
    this.painter.dispose();
    this.editorWatcher.dispose();
  }

  private goToStep(index: number): Promise<void> {
    const position = this.session?.stops.findIndex((stop) => stop.index === index && stop.at === 'body') ?? -1;
    return this.goTo(position);
  }

  private async goTo(position: number): Promise<void> {
    const session = this.session;
    const stop = session?.stops[position];
    const planned = stop && session?.tour.steps[stop.index];
    if (!session || !stop || !planned) {
      return;
    }
    const navigation = ++session.navigation;
    const isCurrent = (): boolean => this.session === session && session.navigation === navigation;
    const previous = session.paint;
    session.position = position;

    const shownIndex = shownIndexFor(session.tour, stop);
    const shown = shownIndex === undefined ? undefined : session.tour.steps[shownIndex];
    if (shownIndex === undefined || !shown) {
      return;
    }

    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(shown.uri));
    if (!isCurrent()) {
      return;
    }
    const resolution = resolveStep(shown, document.getText().split(/\r?\n/));
    const { step, callLine } = framingFor(stop, planned, resolution);
    const revisit = stop.at === 'resume';
    // The original call line belongs to the caller's code, so it moves with it like the resume line does.
    const delta = resolution.status === 'moved' ? resolution.delta : 0;
    const { returnedFrom } = stop;
    const returnedAt = returnedFrom && returnedFrom.line + delta;
    const callee = returnedFrom && session.tour.steps[returnedFrom.step];
    const returnedLabel = callee ? functionName(callee) ?? returnedFrom.call ?? stepLabel(callee) : returnedFrom?.call;
    const returnedCall = returnedFrom?.call;
    let scope: ScopeFrame | undefined;
    const uri = document.uri.toString();
    const sameFile = previous?.uri === uri;
    const sameStep = sameFile && previous?.stepNumber === shownIndex + 1 && previous.revisit === revisit;

    const editor = await vscode.window.showTextDocument(document, {
      viewColumn: vscode.ViewColumn.One,
      preserveFocus: false,
    });
    const atCall = callLine !== undefined;
    const focus =
      callLine !== undefined ? lineSpan(document, callLine, callLine) : lineSpan(document, step.line, step.endLine);

    this.render(session, {
      ...stop,
      resolution,
      shown: step,
      shownIndex,
      isFirst: position === 0,
      isLast: position === session.stops.length - 1,
    });

    const paintAt = (level: FadeLevel): void => {
      // Highlighting the wrong code is worse than none; the panel explains what's missing.
      session.paint =
        resolution.status === 'missing'
          ? undefined
          : {
              ...this.paintFor(session, { step, shownIndex, stopIndex: stop.index, uri, level, atCall, revisit }),
              returnedAt,
              returnedLabel,
              returnedCall,
              scope,
            };
      this.repaint();
    };

    // The outline can lag behind; draw the frame when it arrives instead of holding up the step.
    void locate(document, step.line).then(({ fn: found, container }) => {
      if (!found || !isCurrent() || resolution.status === 'missing') {
        return;
      }
      scope = { ...found, container };
      if (session.paint) {
        session.paint = { ...session.paint, scope };
        this.repaint();
      }
    });

    if (sameStep) {
      paintAt(2);
      await smoothScroll(editor, focus, isCurrent);
      return;
    }

    if (sameFile) {
      await Promise.all([smoothScroll(editor, focus, isCurrent), this.fadeIn(paintAt, isCurrent)]);
    } else {
      editor.revealRange(
        focus,
        focus.end.line - focus.start.line > CENTER_MAX_LINES
          ? vscode.TextEditorRevealType.AtTop
          : vscode.TextEditorRevealType.InCenter,
      );
      await this.fadeIn(paintAt, isCurrent);
    }
  }

  private render(session: Session, view: PanelView): void {
    session.view = view;
    void renderPanel(session.panel.webview, session.tour, view, {
      depths: session.depths,
      containers: session.containers,
      repos: session.repos,
    }).then((html) => {
      if (this.session === session && session.view === view) {
        session.panel.webview.html = html;
      }
    });
  }

  // Outlines can take a moment on a cold language server, so the tree first renders without class names.
  private async loadContainers(session: Session): Promise<void> {
    const containers = await Promise.all(
      session.tour.steps.map(async (step) => {
        try {
          const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(step.uri));
          return (await locate(document, step.line)).container;
        } catch {
          return undefined;
        }
      }),
    );
    if (this.session !== session) {
      return;
    }
    session.containers = containers;
    if (session.view) {
      this.render(session, session.view);
    }
  }

  private async loadRepos(session: Session): Promise<void> {
    const repos = await Promise.all(session.tour.steps.map((step) => repoName(vscode.Uri.parse(step.uri).fsPath)));
    if (this.session !== session) {
      return;
    }
    session.repos = repos;
    if (session.view) {
      this.render(session, session.view);
    }
  }

  private async fadeIn(paintAt: (level: FadeLevel) => void, isCurrent: () => boolean): Promise<void> {
    for (const level of FADE_STEPS) {
      if (!isCurrent()) {
        return;
      }
      paintAt(level);
      await sleep(FADE_STEP_MS);
    }
  }

  private paintFor(
    session: Session,
    frame: {
      step: TourStep;
      shownIndex: number;
      stopIndex: number;
      uri: string;
      level: FadeLevel;
      atCall: boolean;
      revisit: boolean;
    },
  ): Omit<Paint, 'returnedAt' | 'returnedLabel' | 'returnedCall' | 'scope'> & { uri: string } {
    const { step, shownIndex, stopIndex, uri, level, atCall, revisit } = frame;
    const following = session.tour.steps[stopIndex + 1];
    const returnsTo = step.resume ? session.tour.steps[step.resume.step - 1] : undefined;
    return {
      uri,
      step,
      stepNumber: shownIndex + 1,
      nextLabel: following
        ? `${following.via === 'call' ? '' : `⇢ ${following.via} · `}${stepLabel(following)}`
        : undefined,
      returnLabel: returnsTo ? `back to ${stepLabel(returnsTo)}` : undefined,
      level,
      atCall,
      revisit,
    };
  }

  private repaint(): void {
    const paint = this.session?.paint;
    for (const editor of vscode.window.visibleTextEditors) {
      this.painter.paint(editor, paint && editor.document.uri.toString() === paint.uri ? paint : undefined);
    }
  }
}
