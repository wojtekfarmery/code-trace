import { access } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const roots = new Map<string, Promise<string | undefined>>();

async function findRoot(dir: string): Promise<string | undefined> {
  try {
    // `.git` is a folder in a clone and a file in a worktree; either marks the root.
    await access(join(dir, '.git'));
    return dir;
  } catch {
    const parent = dirname(dir);
    return parent === dir ? undefined : rootOf(parent);
  }
}

function rootOf(dir: string): Promise<string | undefined> {
  const cached = roots.get(dir);
  if (cached) {
    return cached;
  }
  const found = findRoot(dir);
  roots.set(dir, found);
  return found;
}

/** The name of the git repository a file belongs to, e.g. `desk` or `viber`. */
export async function repoName(filePath: string): Promise<string | undefined> {
  const root = await rootOf(dirname(filePath));
  return root && basename(root);
}
