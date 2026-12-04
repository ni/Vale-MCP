# Project history

A running log of decisions and non-obvious fixes, for Claude's own context
across sessions and machines. This is committed to git so it stays in sync
with the repo — unlike per-machine assistant memory. It's not a user-facing
changelog; see `CHANGELOG.md` for that.

Add an entry whenever you make a decision, work around something surprising,
or fix a bug whose cause wasn't obvious from the diff alone. Newest first.
Keep entries short — a few lines, not a report.

---

## 2026-12-04 — Security hardening (0.2.0-ni.1)

Decisions from the NI security review. Full brief lives outside the repo.

- **No shell:** `vale` runs with an argument array. The child gets a restricted
  env, so `VALE_MCP_*` and secrets are not passed to it.
- **Approved roots:** `check_file` is limited to `C:\dev` plus
  `VALE_MCP_ALLOWED_ROOTS`. Invalid entries fail closed at startup.
- **Single trusted config:** removed per-file discovery and upward search.
  `config_path` arguments must match the trusted config.
- **`vale_sync`:** approved libraries and URL prefixes only; writes only in the
  trusted styles directory. `#sha256:` pinning needs Vale 3.29+, so it is not
  used. Local Vale is 3.27.0.
- **Integrity:** `build/integrity.json` detects modification. It is not a
  signature; the release checksum is the real control.
- **HTTP is not in this build.** `.github/README.md` previously documented a
  Streamable HTTP server with no auth. Removed; do not re-add without auth and
  review.
- **Symlink test:** skipped on Windows without symlink privilege (EPERM).
- **Known gap:** the PATH-resolved `vale` is trusted unless `VALE_EXECUTABLE`
  is set. Path checks and Vale's file read are not atomic (TOCTOU).

## 2026-08-25 — Dropped outputSchema: SDK emits invalid draft-07 dialect

Claude Desktop rejected `check_text` calls: "the tool's output schema uses
an old JSON Schema draft-07 dialect that the connector can't validate."
Root cause is an SDK bug, not our code — `McpServer`'s `tools/list` handler
calls its Zod→JSON-Schema converter without a `target` option, so it always
emits `$schema: draft-07` even though the MCP spec (SEP-1613) requires
2020-12. Confirmed via `gh issue view 2084` on
modelcontextprotocol/typescript-sdk — still open as of SDK 1.30.0 (also
tracked in #2653, #2677). No public option on `registerTool`/`McpServer` to
override the dialect.

**Fix:** removed the `outputSchema` declaration from `check_file` and
`check_text`. The result still returns `structuredContent` — the SDK's
`validateToolOutput` only validates/requires it when `outputSchema` is
declared, so dropping the schema keeps the structured payload but sidesteps
the broken dialect tag entirely. `inputSchema` still carries the same
draft-07 mislabel, but Claude Desktop's connector didn't reject invocation
over it, only the output.
**Why it matters:** don't re-add `outputSchema` to these tools until the
upstream issues above are closed and the SDK is bumped past whatever version
fixes them — check the issue state first, since re-adding it will
reintroduce this exact failure.

## 2026-08-25 — Dependency bump + migrate to McpServer

Bumped `@modelcontextprotocol/sdk` 1.20.2 → 1.30.0 and `@types/node`/
`typescript` to their latest patch within the existing major (checked via
`gh api repos/modelcontextprotocol/typescript-sdk/releases` for breaking
changes between those versions — none affecting this project's usage).

Declined the TypeScript 7 major bump (still young, new Go-based compiler,
low payoff for this project's size) — stayed on 5.9.x.

Rewrote `src/index.ts` from the low-level `Server` + manual
`CallToolRequestSchema`/`ListToolsRequestSchema` handlers to `McpServer` +
`registerTool()`, because the SDK's own JSDoc now marks `Server` as
`@deprecated` outside "advanced use cases." Net effect:
- Input validation (`path`, `text`, `config_path`) is now zod-schema driven
  instead of manual `if (!x)` checks.
- Tool results use the spec's `structuredContent` field (with a declared
  `outputSchema`) instead of the non-standard `_meta.structured_data` the
  code used before.
- Added `annotations` (`readOnlyHint` etc.) per tool — new-ish SDK feature,
  informational only, no behavior change.
**Why it matters:** if you add a 5th tool, follow the `registerTool` pattern,
not the old switch-statement style — there's no `TOOLS` array or `default:`
case to update anymore.

## 2026-08-25 — Set up project memory/history

Added this file plus root `CLAUDE.md` so project context and decisions
survive across machines via git, instead of living only in a given
developer's local Claude Code memory.

## 2025-11-09 — `check_text` doesn't use stdin

Vale has no `--stdin` flag/mode for JSON output the way the code initially
assumed. `checkText` in `src/vale-runner.ts` was sending `--stdin`, which
doesn't work — fixed to invoke `vale --output=JSON` without it.
**Why it matters:** if `check_text` needs revisiting (e.g. to lint text that
isn't already a file on disk), Vale will need a temp file or similar,
not stdin.

## Project refactor (v0.1.0)

Original single-file implementation was split into `types.ts` / `config.ts`
/ `vale-runner.ts` / `index.ts` for maintainability, and `check_file` /
`vale_status` / `vale_sync` replaced an earlier `style-text` /
`vale-config-info` tool pair. Full rationale in `CHANGELOG.md`.
