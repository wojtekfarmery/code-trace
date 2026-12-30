import * as vscode from 'vscode';

const FUNCTION_KINDS: ReadonlySet<vscode.SymbolKind> = new Set([
  vscode.SymbolKind.Function,
  vscode.SymbolKind.Method,
  vscode.SymbolKind.Constructor,
]);

// The outline can still be loading on a cold language server; the step shouldn't wait on it for long.
const OUTLINE_TIMEOUT_MS = 1500;

const CONTAINER_KINDS: ReadonlySet<vscode.SymbolKind> = new Set([
  vscode.SymbolKind.Class,
  vscode.SymbolKind.Interface,
  vscode.SymbolKind.Module,
  vscode.SymbolKind.Namespace,
  vscode.SymbolKind.Object,
  vscode.SymbolKind.Struct,
]);

export interface EnclosingFunction {
  name: string;
  /** 0-based, whole lines. */
  range: vscode.Range;
}

export interface Location {
  fn: EnclosingFunction | undefined;
  /** The class, namespace or object the function lives in; undefined at module level. */
  container: string | undefined;
}

// The provider returns either a nested DocumentSymbol tree or a flat SymbolInformation list, depending on the language.
function isDocumentSymbol(value: vscode.DocumentSymbol | vscode.SymbolInformation): value is vscode.DocumentSymbol {
  return 'children' in value && 'selectionRange' in value;
}

// `const handle = async () => {}` shows up as a Variable whose range is the arrow function.
function isFunctionLike(symbol: vscode.DocumentSymbol): boolean {
  return (
    FUNCTION_KINDS.has(symbol.kind) ||
    ((symbol.kind === vscode.SymbolKind.Variable || symbol.kind === vscode.SymbolKind.Constant) &&
      symbol.range.end.line > symbol.range.start.line)
  );
}

/** Every symbol whose range contains `line`, outermost first. */
function chain(symbols: readonly vscode.DocumentSymbol[], line: number): vscode.DocumentSymbol[] {
  const hit = symbols.find((symbol) => line >= symbol.range.start.line && line <= symbol.range.end.line);
  return hit ? [hit, ...chain(hit.children, line)] : [];
}

async function outline(document: vscode.TextDocument): Promise<vscode.DocumentSymbol[]> {
  const symbols = vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined>(
    'vscode.executeDocumentSymbolProvider',
    document.uri,
  );
  const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), OUTLINE_TIMEOUT_MS));
  return ((await Promise.race([symbols, timeout])) ?? []).filter(isDocumentSymbol);
}

/** The innermost function around a 1-based line, and the class or namespace that holds it. */
export async function locate(document: vscode.TextDocument, line: number): Promise<Location> {
  const path = chain(await outline(document), line - 1);
  const fnAt = path.findLastIndex(isFunctionLike);
  const found = path[fnAt];
  const container = path.slice(0, fnAt === -1 ? path.length : fnAt).findLast((symbol) => CONTAINER_KINDS.has(symbol.kind));
  return {
    fn: found && {
      name: found.name,
      range: new vscode.Range(found.range.start.line, 0, found.range.end.line, 0),
    },
    container: container?.name,
  };
}
