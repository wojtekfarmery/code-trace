import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { TourPlayer } from './player';
import { installSkill, offerSkill } from './skill';
import { loadTour } from './tour';

const TOURS_DIR = join(homedir(), '.claude', 'tours');

interface TourPickItem extends vscode.QuickPickItem {
  tourPath: string;
}

async function startTour(player: TourPlayer, tourPath: string): Promise<void> {
  try {
    await player.start(await loadTour(tourPath));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`Trace: can't open ${tourPath}: ${reason}`);
  }
}

async function loadTourItem(fileName: string): Promise<{ item: TourPickItem; modified: number }> {
  const tourPath = join(TOURS_DIR, fileName);
  const [tour, info] = await Promise.all([loadTour(tourPath).catch(() => undefined), stat(tourPath)]);
  return {
    modified: info.mtimeMs,
    item: {
      label: tour?.title ?? fileName,
      description: info.mtime.toLocaleString(),
      detail: tour ? tour.description : 'Invalid tour file',
      tourPath,
    },
  };
}

async function pickTour(player: TourPlayer): Promise<void> {
  const fileNames = await readdir(TOURS_DIR)
    .then((names) => names.filter((name) => name.endsWith('.tour')))
    .catch((): string[] => []);

  if (fileNames.length === 0) {
    void vscode.window.showInformationMessage(`Trace: no tours in ${TOURS_DIR} yet`);
    return;
  }

  const tours = await Promise.all(fileNames.map(loadTourItem));
  tours.sort((a, b) => b.modified - a.modified);

  const picked = await vscode.window.showQuickPick(
    tours.map(({ item }) => item),
    { placeHolder: 'Open a trace tour', matchOnDescription: true, matchOnDetail: true },
  );
  if (picked) {
    await startTour(player, picked.tourPath);
  }
}

const pointHighlight = vscode.window.createTextEditorDecorationType({
  isWholeLine: true,
  backgroundColor: 'rgba(245, 158, 11, 0.18)',
  overviewRulerLane: vscode.OverviewRulerLane.Full,
  overviewRulerColor: 'rgba(245, 158, 11, 0.8)',
});

const POINT_TARGET = /^(.+):(\d+)(?:-(\d+))?$/;

const points = new Map<string, vscode.Range[]>();

function paintPoints(): void {
  for (const editor of vscode.window.visibleTextEditors) {
    editor.setDecorations(pointHighlight, points.get(editor.document.uri.toString()) ?? []);
  }
}

function clearPoints(): void {
  points.clear();
  paintPoints();
}

function parseTarget(at: string): { uri: vscode.Uri; range: vscode.Range } | undefined {
  const match = POINT_TARGET.exec(at);
  const file = match?.[1];
  const line = Number(match?.[2]);
  if (!file || !(line >= 1)) {
    return undefined;
  }
  const endLine = Math.max(Number(match?.[3] ?? line), line);
  return { uri: vscode.Uri.file(file), range: new vscode.Range(line - 1, 0, endLine - 1, 0) };
}

async function pointAt(query: URLSearchParams): Promise<void> {
  const targets = query.getAll('at').map(parseTarget);
  const [first] = targets;
  if (!first || targets.includes(undefined)) {
    void vscode.window.showErrorMessage('Trace: link needs ?at=<absolute path>:<line>[-<endLine>], repeatable');
    return;
  }
  if (query.has('reset')) {
    points.clear();
  }
  for (const target of targets) {
    if (!target) {
      continue;
    }
    const key = target.uri.toString();
    const ranges = points.get(key) ?? [];
    if (!ranges.some((range) => range.isEqual(target.range))) {
      ranges.push(target.range);
    }
    points.set(key, ranges);
  }
  try {
    const editor = await vscode.window.showTextDocument(first.uri, { selection: new vscode.Range(first.range.start, first.range.start) });
    editor.revealRange(first.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`Trace: can't point at ${first.uri.fsPath}: ${reason}`);
  }
  paintPoints();
}

function handleUri(player: TourPlayer, uri: vscode.Uri): Promise<void> {
  if (uri.path === '/point') {
    return pointAt(new URLSearchParams(uri.query));
  }
  if (uri.path !== '/open') {
    return Promise.resolve();
  }
  const tourPath = new URLSearchParams(uri.query).get('tour');
  if (!tourPath) {
    void vscode.window.showErrorMessage('Trace: link is missing ?tour=<absolute path>');
    return Promise.resolve();
  }
  return startTour(player, tourPath);
}

export function activate(context: vscode.ExtensionContext): void {
  const player = new TourPlayer();

  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  statusItem.text = '$(map) Tours';
  statusItem.tooltip = 'Open a trace tour (⌃⌥⌘T)';
  statusItem.command = 'followTheCode.pickTour';
  statusItem.show();

  context.subscriptions.push(
    player,
    statusItem,
    vscode.commands.registerCommand('followTheCode.pickTour', () => pickTour(player)),
    vscode.commands.registerCommand('followTheCode.next', () => player.next()),
    vscode.commands.registerCommand('followTheCode.previous', () => player.previous()),
    vscode.commands.registerCommand('followTheCode.end', () => player.end()),
    vscode.window.registerUriHandler({ handleUri: (uri) => handleUri(player, uri) }),
    pointHighlight,
    vscode.window.onDidChangeVisibleTextEditors(paintPoints),
    vscode.commands.registerCommand('followTheCode.clearPoints', clearPoints),
    vscode.commands.registerCommand('followTheCode.installSkill', () => installSkill(context)),
  );

  void offerSkill(context);
}
