---
name: trace
description: Trace how a piece of code works step by step and play it as a tour in VS Code, highlighting each function with an explanation panel beside it. Use when the user types /trace or asks to trace, walk through, or explain step by step how something works in the code.
---

# Trace

The user wants to understand how something works by stepping through the real code in VS Code. Your output is a `.tour` file that the Follow the Code extension plays automatically, not a long chat answer.

## Steps

1. Find the entry point for the user's question (route, handler, command, event listener, exported function).
2. Follow the actual execution path hop by hop: entry → each meaningful call → where the result ends up. Use Grep/Read; skip trivial wrappers and boilerplate.
3. Read every file and line range you cite. Never guess line numbers. Each step highlights `line`–`endLine`, so the range must cover exactly the function or block that matters.
4. For every step, also record:
   - `anchor`: the text of line `line`, copied exactly and trimmed (e.g. `export async function loadTour(path: string): Promise<Tour> {`). If the code moves later, the player finds the step again by this text.
   - `next`: the line inside this step that calls into the next step (the call site). The player lights it up and then jumps to the next step's definition, so it must be the actual call. For an HTTP request, queue publish or emitted event, `next` is the line that sends it (the `fetch`, `post`, `publish`, `emit`), and the receiving step says how it was reached with `via`. Omit `next` on the last step and on a step that returns (use `resume`).
   - `call`: the callee exactly as written on the `next` line (`loadTour`, `player.start`, `this.goTo`). The player highlights just that call expression, so it must appear on that line followed by `(`.
   - `resume` (instead of `next`, when the step returns rather than calling onward): `{ "step": <earlier step number>, "line": <line in that step>, "call": "<callee on that line>" }`. Use it when control goes back up to a caller, which then calls the next step. Example: `parseTour` returns to line 16 of step 2, which then calls `player.start`. The player shows a ↩ at the end of the step, then goes back to that line before jumping on. Never give both `next` and `resume`.
   - `via` (on the receiving step): how control got here. `"call"` (default, omit it) for a normal function call; `"http"` when the previous step sent a request and waits for the response, including into another repo; `"queue"` or `"event"` when it was handed off and nobody waits (queue consumer, webhook fired later, event listener, alarm, cron). The step tree nests `call` and `http` under the caller and starts a new top-level branch for `queue` and `event`, so get this right or the tree lies.
   - Every return matters for the tree: when a step finishes and control goes back up (to the caller, or back across an HTTP call to the other repo) and the next step happens there, give that step `resume`. Without it the tree draws the next step as a sibling at the same depth, as if it were still inside the callee.
   - `focus` (optional): the one or two lines the description talks about, besides the entry and call. They get a light tint. Leave it out when the description is only about the flow.
   - `path`: the line ranges inside `line`–`endLine` that run in this scenario. Lines not listed fade out, which is how branches show. Leave out the bodies of `if`/`else`/`catch`/early returns that are not taken; keep the condition lines themselves so the user sees the decision. Omit `path` only when every line runs.
5. Write the tour to `~/.claude/tours/<short-kebab-slug>.tour`. Never write tours inside a repo.
6. Open it. This brings VS Code to the front, highlights step 1 and opens the explanation panel:
   ```bash
   open "vscode://wojtekfarmery.follow-the-code/open?tour=$HOME/.claude/tours/<slug>.tour"
   ```
7. In chat, reply with just the tour title and one line on what it covers.

## Tour format

```json
{
  "title": "How X works",
  "description": "One sentence on what this tour traces.",
  "steps": [
    {
      "uri": "file:///Users/you/code/my-app/src/server/routes.ts",
      "line": 42,
      "endLine": 58,
      "anchor": "export async function handleRequest(req: Request): Promise<Response> {",
      "path": [[42, 45], [52, 58]],
      "next": 57,
      "call": "handleMessage",
      "focus": [48],
      "minor": false,
      "via": "call",
      "title": "Request enters the router",
      "description": "Markdown explanation of this step."
    }
  ]
}
```

- `uri` is an absolute `file://` URL.
- `line` and `endLine` are 1-based and inclusive. Usually the whole function; for a long function, just the part that matters. Omit `endLine` to highlight a single line.
- `path` entries are a line number or an inclusive `[start, end]` pair, all inside `line`–`endLine`.
- `next` is a single line inside `line`–`endLine`; `call` names the callee on that line.
- `focus` lines must be inside `line`–`endLine`.
- Emphasis is automatic: the first line and the `next` line are tinted strongest, `focus` lines lightly, other path lines not at all, skipped lines fade.
- Long steps (over ~15 lines): narrow `line`–`endLine` to the part that matters, or give a `path`.
- `title` is a short heading for the step (3-6 words).
- The first step should say where the flow starts and what triggers it.
- The last step should say where the flow ends (response sent, row written, event emitted) and sum up the path.

## Scenario

Reading code can't tell which branch runs at runtime, so every tour follows one scenario. Trace the main successful path unless the user names a different one ("what happens when the token is expired"). Put the scenario in the tour title ("How a link opens a tour, when the link is valid"), and in the last step list the forks you skipped so the user can ask for them.

## Step descriptions

The point is understanding, not narration. The user can already read the code; tell them what it means. Write like an engineer explaining it to a teammate at their desk.

Each description answers, in 2-4 short sentences:

1. **What this does for the question asked.** Tie it to the user's scenario, not a generic summary of the function.
2. **Why it's built this way.** What problem it solves, what would break or go wrong without it. If you're asking "why?" in your head, write the question and answer it ("Why the lock? Two uploads can init the same bot at once.").
3. **The one non-obvious thing**, if there is one: a side effect, an async boundary, a cache, a type getting narrowed, something intentionally left out. Say so when you're not sure ("Probably to avoid…, not 100% sure").

Voice:

- Plain words, short sentences, "we" for the codebase. Start with the problem or the fact, never with "This function…".
- Show a call chain as arrows when it helps: `authorizeUser` -> `getOrCreateUserById` -> `createWorkspace`.
- No filler, no wrap-up sentence, no restating the code line by line, no "ensures", "robust", "seamlessly", "comprehensive", "preserving the existing behavior".
- Don't say how you get to the next step; the panel and the highlight already show the hop.
- Keep code quotes short; the editor already shows the code.

Bad: "Parses the tour JSON and validates each step, ensuring the data is well-formed before playback."
Good: "The tour file is written by Claude, so nothing guarantees its shape. `parseTour` checks it before the player touches it, otherwise a bad `resume` would send you to a step that doesn't exist."

The tour `description` is the short answer to the user's question in the same voice: what happens end to end, in 1-2 sentences.

Mark a step `"minor": true` when it's a small detour the user should notice but not dwell on (parsing, a lookup, a guard, a small helper). The step list draws it lighter so the main path stands out. Major steps are the ones that answer the question.

## Scope

- Aim for 5-15 steps. If the flow is bigger, trace the main path and mention the branches you skipped in the last step.
- Only write inside `~/.claude/tours/`. Never edit application code during a trace.
