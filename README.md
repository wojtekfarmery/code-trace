# Follow the Code

Ask Claude Code how something works and step through the answer in VS Code. Each step highlights the real code, with an explanation panel beside it.

## Install

You need two pieces: the extension plays tours, and the Claude Code skill writes them.

1. Install **Follow the Code** from the VS Code Marketplace.
2. Click **Install** when it offers to add the `/trace` skill, or run **Trace: Install Claude Skill** later. You can also install it from the terminal:

   ```bash
   npx skills add https://github.com/wojtekfarmery/code-trace
   ```

## Use

In Claude Code:

```
/trace how does a login request get authenticated?
```

Claude follows the code, writes a tour to `~/.claude/tours/`, and opens it in VS Code. The skill opens tours with the macOS `open` command; on other systems, use **Trace: Open Tour**.

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| Trace: Open Tour | `Ctrl+Alt+Cmd+T` | `Ctrl+Alt+T` |
| Trace: Next Step | `Ctrl+.` | `Ctrl+.` |
| Trace: Previous Step | `Ctrl+,` | `Ctrl+,` |
| Trace: End Tour | | |
| Trace: Clear Pointers | | |
| Trace: Install Claude Skill | | |

Tours store absolute file paths, so they only open on the machine they were written on.

## Code pointers (optional)

The extension also handles links that jump to a range of lines and keep it highlighted. To have Claude use them in normal answers, add this to your `~/.claude/CLAUDE.md`:

```markdown
When you reference code, link it as
`[file.ts:42-51](vscode://wojtekfarmery.follow-the-code/point?at=/abs/path/file.ts:42-51)`.
Read the lines first, never guess them, and URL-encode spaces.
```

Repeat `at` to highlight several places, and add `reset=1` to clear the previous highlights.

## Development

```bash
npm install
npm run install-ext
```

This builds `follow-the-code.vsix` and installs it in VS Code.

## License

MIT
