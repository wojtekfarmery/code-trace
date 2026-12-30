import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { Resolution } from './anchor';
import { functionName, type PlannedStop } from './plan';
import type { Tour, TourStep } from './tour';

export type PanelMessage = { type: 'next' } | { type: 'prev' } | { type: 'goto'; index: number };

export function isPanelMessage(value: unknown): value is PanelMessage {
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    return false;
  }
  if (value.type === 'next' || value.type === 'prev') {
    return true;
  }
  return value.type === 'goto' && 'index' in value && typeof value.index === 'number';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fileName(step: TourStep): string {
  return vscode.Uri.parse(step.uri).path.split('/').pop() ?? step.uri;
}

export function stepLabel(step: TourStep): string {
  return step.title ?? `${fileName(step)}:${step.line}`;
}

export interface PanelView extends PlannedStop {
  isFirst: boolean;
  isLast: boolean;
  resolution: Resolution;
  /** The step as drawn for this stop; for a resume stop, the earlier step control returned to. */
  shown: TourStep;
  shownIndex: number;
}

function driftNote(resolution: Resolution): string {
  switch (resolution.status) {
    case 'ok':
      return '';
    case 'moved': {
      const { delta } = resolution;
      return `<p class="note">The code moved ${Math.abs(delta)} line${Math.abs(delta) === 1 ? '' : 's'} ${delta > 0 ? 'down' : 'up'} since this tour was written; the step follows it.</p>`;
    }
    case 'missing':
      return `<p class="note warn">This step is out of date: <code>${escapeHtml(resolution.step.anchor ?? '')}</code> isn't in the file any more, so nothing is highlighted.</p>`;
  }
}

export interface TreeInfo {
  depths: readonly number[];
  containers: readonly (string | undefined)[];
  repos: readonly (string | undefined)[];
}

interface TreeRow {
  index: number;
  step: TourStep;
  depth: number;
  /** Set on the first step in a new repository, when the trace spans more than one. */
  repo: string | undefined;
  /** `file · Class`, only on a step whose place differs from the step before it. */
  place: string | undefined;
}

// Kept apart from the HTML so "show the place only when it changes" is a plain function of the tour.
export function layoutTree(tour: Tour, tree: TreeInfo): readonly TreeRow[] {
  const crossesRepos = new Set(tree.repos.filter(Boolean)).size > 1;
  let lastRepo: string | undefined;
  let lastPlace: string | undefined;
  return tour.steps.map((step, index) => {
    const repo = tree.repos[index];
    const newRepo = crossesRepos && repo !== undefined && repo !== lastRepo;
    if (newRepo) {
      lastRepo = repo;
      lastPlace = undefined;
    }
    const container = tree.containers[index];
    const place = container ? `${fileName(step)} · ${container}` : fileName(step);
    const showPlace = place !== lastPlace;
    lastPlace = place;
    return {
      index,
      step,
      depth: tree.depths[index] ?? 0,
      repo: newRepo ? repo : undefined,
      place: showPlace ? place : undefined,
    };
  });
}

/**
 * The step list as a call tree. Indent means call depth and nothing else; where the code lives is a label on the
 * row, and the steps you are inside right now carry an accent rail.
 */
function renderTree(rows: readonly TreeRow[], current: number, inside: ReadonlySet<number>): string {
  return rows
    .map(({ index, step, depth, repo, place }) => {
      const divider = repo ? `<li class="repo"><span>${escapeHtml(repo)}</span></li>` : '';
      const name = functionName(step);
      const classes = ['step', index === current ? 'now' : '', inside.has(index) ? 'inside' : '', step.minor ? 'minor' : '']
        .filter(Boolean)
        .join(' ');
      return (
        divider +
        `<li class="${classes}" data-index="${index}" style="--depth:${depth}">` +
        (name ? `<span class="fn-name">${escapeHtml(name)}</span>` : '') +
        (step.via === 'call' ? '' : `<span class="via">${escapeHtml(step.via)}</span>`) +
        `<span class="title">${escapeHtml(step.title ?? '')}</span>` +
        `<span class="place">${place ? escapeHtml(place) : ''}</span>` +
        `<span class="num">${index + 1}</span></li>`
      );
    })
    .join('');
}

export async function renderPanel(
  webview: vscode.Webview,
  tour: Tour,
  view: PanelView,
  tree: TreeInfo,
): Promise<string> {
  const { index, at, isFirst, isLast, resolution, shown: step, shownIndex, stack } = view;
  const current = tour.steps[index];
  const nonce = randomBytes(16).toString('hex');
  const total = tour.steps.length;
  const lines = step.endLine === step.line ? `${step.line}` : `${step.line}–${step.endLine}`;
  const following = tour.steps[index + 1];

  const resumed = at === 'resume' && current && step.next !== undefined;
  const nameOf = (s: TourStep): string => functionName(s) ?? stepLabel(s);
  const callee = view.returnedFrom && tour.steps[view.returnedFrom.step];
  const heading = resumed ? `Back in ${stepLabel(step)}` : stepLabel(step);
  const crumbs = stack
    .map((i, depth) => {
      const s = tour.steps[i];
      const name = escapeHtml(s ? nameOf(s) : `step ${i + 1}`);
      return depth === stack.length - 1 ? `<strong>${name}</strong>` : name;
    })
    .join(' <span class="sep">›</span> ');
  const returned = resumed && callee ? `<p class="returned">↩ Returned from <code>${escapeHtml(nameOf(callee))}</code></p>` : '';
  const body = resumed
    ? `<p><strong>${escapeHtml(stepLabel(current))}</strong> returned, so control is back in step ${shownIndex + 1}. ` +
      `Line ${step.next} continues${step.call ? ` with <code>${escapeHtml(step.call)}</code>` : ''}` +
      `${following ? ` → <strong>${escapeHtml(stepLabel(following))}</strong>` : ''}.</p>`
    : await vscode.commands.executeCommand<string>('markdown.api.render', step.description);
  const stage = at === 'call' ? ' · call site' : at === 'resume' ? ' · back in caller' : '';

  const steps = renderTree(layoutTree(tour, tree), index, new Set(stack));

  const nextHint =
    following && step.next !== undefined
      ? `<p class="hop ${at === 'body' ? '' : 'here'}">Line ${step.next} calls → ${escapeHtml(stepLabel(following))}</p>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    padding: 12px 16px;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }
  .muted { color: var(--vscode-descriptionForeground); font-size: 0.9em; }
  h2 { font-size: 1.2em; margin: 4px 0 2px; }
  .where { font-family: var(--vscode-editor-font-family); }
  code { font-family: var(--vscode-editor-font-family); }
  pre { background: var(--vscode-textCodeBlock-background); padding: 8px; overflow-x: auto; }
  .hop { color: var(--vscode-descriptionForeground); }
  .note { color: var(--vscode-descriptionForeground); font-size: 0.9em; font-style: italic; }
  .note.warn { color: var(--vscode-editorWarning-foreground); font-style: normal; }
  .stack { font-family: var(--vscode-editor-font-family); font-size: 0.9em; margin: 6px 0 0; color: var(--vscode-descriptionForeground); }
  .stack strong { color: var(--vscode-foreground); }
  .sep { opacity: 0.6; }
  .returned { color: var(--vscode-charts-red, #dc2626); font-weight: 600; margin: 6px 0; }
  .hop.here { color: var(--vscode-foreground); font-weight: 600; }
  nav { display: flex; gap: 8px; margin: 16px 0; }
  button {
    font: inherit; cursor: pointer; border: none; padding: 4px 12px;
    background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
  }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:disabled { opacity: 0.4; cursor: default; }
  ol { list-style: none; padding: 6px 0 0; margin: 0 -16px; border-top: 1px solid var(--vscode-widget-border, rgba(128,128,128,.25)); }
  li { display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 16px; white-space: nowrap; font-size: 13px; }
  li.repo { height: auto; margin: 10px 0 4px; gap: 8px; font-size: 10.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--vscode-charts-yellow, #d97706); }
  li.repo:first-child { margin-top: 0; }
  li.repo::after { content: ''; flex: 1; border-top: 1px solid currentColor; opacity: .35; }
  li.step { cursor: pointer; padding-left: calc(14px + var(--depth) * 10px); border-left: 2px solid transparent; }
  li.step.inside { border-left-color: var(--vscode-charts-yellow, #d97706); }
  li.step:hover { background: var(--vscode-list-hoverBackground); }
  li.step.now { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground, var(--vscode-foreground)); }
  li.step.now .fn-name { font-weight: 600; }
  .fn-name { flex: none; font-family: var(--vscode-editor-font-family); font-size: 12.5px; color: var(--vscode-symbolIcon-methodForeground, #8250df); }
  .title { color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; min-width: 40px; }
  li.step.now .title { color: inherit; }
  li.step.minor { opacity: .6; font-size: 12px; }
  li.step.minor.now { opacity: 1; }
  .via { flex: none; font-size: 10.5px; padding: 0 5px; border-radius: 8px; line-height: 15px; color: var(--vscode-charts-yellow, #d97706); border: 1px solid currentColor; opacity: .85; }
  .place { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-family: var(--vscode-editor-font-family); font-size: 11px; color: var(--vscode-descriptionForeground); opacity: .75; }
  .num { flex: none; width: 2.2em; text-align: right; font-size: 11px; color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
  <div class="muted">${escapeHtml(tour.title)} · step ${index + 1} of ${total}${stage}</div>
  <div class="stack">${crumbs}</div>
  ${index === 0 && at === 'body' && tour.description ? `<p class="answer">${escapeHtml(tour.description)}</p>` : ''}
  <h2>${escapeHtml(heading)}</h2>
  ${returned}
  <div class="muted where">${escapeHtml(fileName(step))}:${lines}</div>
  ${driftNote(resolution)}
  <div class="body">${body}</div>
  ${nextHint}
  <nav>
    <button id="prev" ${isFirst ? 'disabled' : ''}>← Prev (⌃&lt;)</button>
    <button id="next" class="primary" ${isLast ? 'disabled' : ''}>Next (⌃&gt;) →</button>
  </nav>
  <ol>${steps}</ol>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('prev').addEventListener('click', () => vscode.postMessage({ type: 'prev' }));
    document.getElementById('next').addEventListener('click', () => vscode.postMessage({ type: 'next' }));
    for (const li of document.querySelectorAll('li.step[data-index]')) {
      li.addEventListener('click', () => vscode.postMessage({ type: 'goto', index: Number(li.dataset.index) }));
    }
  </script>
</body>
</html>`;
}
