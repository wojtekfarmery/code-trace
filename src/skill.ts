import { access, copyFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';

const SKILL_PATH = join(homedir(), '.claude', 'skills', 'trace', 'SKILL.md');
const DISMISSED_KEY = 'skillPromptDismissed';

function skillExists(): Promise<boolean> {
  return access(SKILL_PATH).then(
    () => true,
    () => false,
  );
}

async function copySkill(context: vscode.ExtensionContext): Promise<void> {
  try {
    await mkdir(dirname(SKILL_PATH), { recursive: true });
    await copyFile(context.asAbsolutePath(join('skills', 'trace', 'SKILL.md')), SKILL_PATH);
    void vscode.window.showInformationMessage('Skill installed. Start a new Claude Code session and type /trace followed by your question.');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`Trace: can't install the skill: ${reason}`);
  }
}

export async function installSkill(context: vscode.ExtensionContext): Promise<void> {
  if (await skillExists()) {
    const choice = await vscode.window.showWarningMessage(
      `Replace the existing skill at ${SKILL_PATH}?`,
      { modal: true, detail: 'Any edits you made to it will be lost.' },
      'Replace',
    );
    if (choice !== 'Replace') {
      return;
    }
  }
  await copySkill(context);
}

export async function offerSkill(context: vscode.ExtensionContext): Promise<void> {
  if (context.globalState.get<boolean>(DISMISSED_KEY) || (await skillExists())) {
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    'Follow the Code needs its /trace skill so Claude Code can write tours. Install it to ~/.claude/skills?',
    'Install',
    "Don't Ask Again",
  );
  if (choice === 'Install') {
    await copySkill(context);
  } else if (choice === "Don't Ask Again") {
    await context.globalState.update(DISMISSED_KEY, true);
  }
}
