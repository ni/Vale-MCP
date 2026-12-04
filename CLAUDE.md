# Vale MCP Server

MCP (Model Context Protocol) server that exposes [Vale](https://vale.sh/) prose
linting to AI coding assistants (Claude Desktop, Cursor, etc.) over stdio.

## Architecture

- `src/index.ts` — MCP server entry point, built on the high-level `McpServer`
  API (`registerTool`, zod input/output schemas — not the low-level `Server`
  class, which the SDK now marks `@deprecated` for anything but advanced use
  cases). Handles CLI flags (`--debug`, `--help`, `--version`,
  `--verify-integrity`) and resolves the trusted `.vale.ini` on startup.
- `src/vale-runner.ts` — runs the `vale` binary with an argument array (no
  shell) and a restricted child environment: install detection, `check_file`,
  `check_text`, `vale sync`.
- `src/security.ts` — the policy layer: approved roots (`C:\dev` plus
  `VALE_MCP_ALLOWED_ROOTS`), file/extension checks, trusted-config comparison,
  package approval, sync destination checks, and executable resolution. Add
  new access rules here, not in the tool handlers.
- `src/config.ts` — config discovery (`VALE_CONFIG_PATH`, then cwd `.vale.ini`)
  and `resolveTrustedConfig`.
- `src/identity.ts` — NI package name, binary name, and upstream provenance.
- `src/integrity.ts` — SHA-256 manifest of `build/` (`build/integrity.json`)
  and its verification. Detects modification; it is not a signature.
- `src/types.ts` — shared TypeScript types.
- Build output goes to `build/` (compiled JS is committed — the `bin` entry
  point `ni-vale-mcp` points at `build/index.js`). `npm run build` also writes
  `build/integrity.json`, so rebuild after any `src/` change.
- The server is stdio-only. There is no HTTP transport in this build.

### Tools exposed

- `vale_status` — check Vale is installed, with platform install instructions.
- `vale_sync` — run `vale sync` to download style packages (fixes E100 errors).
- `check_file` — lint a file path.
- `check_text` — lint a text string directly. Note: Vale has no stdin support
  for this — see history entry below before changing it.

### Config resolution priority

1. `VALE_CONFIG_PATH` env var, when it points to a readable file. An invalid
   value is an error, not a fallback.
2. `.vale.ini` in `process.cwd()`

There is no per-file discovery and no upward search. Every tool uses the same
trusted config. A `config_path` argument is accepted only if it matches it.

## Commands

```bash
npm run build           # tsc, then write build/integrity.json
npm run watch           # tsc --watch
npm start               # run build/index.js
npm test                # build + tests in test/ (needs Vale on PATH)
npm run verify-integrity # check build/ against build/integrity.json
```

Tests live in `test/` (not `src/`, because `tsconfig` sets `rootDir: src`)
and import from `build/`. They use Node's built-in test runner. CI does not
run them; CI runs `npm run build` and fails if `build/` differs from git.

## Conventions

- TypeScript, ES modules (`"type": "module"` — use `.js` extensions in
  relative imports, per NodeNext resolution).
- Requires Node >= 22 and Vale >= 3.0 (see readme.md for install docs).
- `build/` is committed to the repo (it ships via `files` in package.json) —
  keep it in sync with `src/` when committing source changes.
- Release-facing changes go in `CHANGELOG.md`. Project-internal reasoning,
  decisions, and session history go in [.claude/history.md](.claude/history.md)
  — check it before touching `check_text`/stdin handling or config discovery,
  both of which have already had non-obvious fixes.
