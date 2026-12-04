# Changelog

## Version 0.2.0-ni.1 - NI security hardening

### NI-only changes

This is a non-upstream change. See [.github/UPSTREAM.md](.github/UPSTREAM.md).

- **Package identity:** renamed to `@ni/vale-mcp`, version `0.2.0-ni.1`,
  `private: true` (not published to npm), binary `ni-vale-mcp`, repository
  `ni/Vale-MCP`. Removed the `install:global`, `uninstall:global`, and
  `prepublishOnly` scripts. `author` still credits upstream.
- **Command execution:** `vale` runs with an argument array and no shell.
  Tool callers cannot supply commands, executables, or resources. The child
  process receives a restricted environment.
- **File access:** `check_file` reads only files inside `C:\dev` (Windows) or
  `VALE_MCP_ALLOWED_ROOTS`. Invalid root entries stop the server at startup.
- **Config:** one trusted configuration. Removed per-file discovery and the
  upward search. An invalid `VALE_CONFIG_PATH` is an error. Tool-supplied
  `config_path` must match the trusted configuration.
- **`vale_sync`:** downloads only approved libraries (`Microsoft` by default,
  plus `VALE_MCP_APPROVED_PACKAGES`) from approved URL prefixes
  (`VALE_MCP_APPROVED_PACKAGE_URLS`). Writes only within the trusted styles
  directory.
- **Executable pinning:** `VALE_EXECUTABLE` (absolute path) and
  `VALE_EXECUTABLE_SHA256` (expected hash).
- **Integrity:** `npm run build` writes `build/integrity.json`;
  `--verify-integrity` checks it.
- **Review fixes:** containment checks use Windows path rules on Windows and
  POSIX rules elsewhere. The trusted config must not contain a `[DEFAULT]` or
  other section that overrides `StylesPath` or `Packages`, and Vale runs with
  `--no-global` so a user-level Vale config cannot change results. `check_file`
  passes a config-relative `--path` so path-scoped sections apply. `check_text`
  rejects text over 10 MiB before running Vale.
- **Dependencies:** `npm audit fix` cleared all 10 reported vulnerabilities.
  `@modelcontextprotocol/sdk` 1.30.0 → 1.32.2 and `zod` → 4.6.7 (transitive
  locks; `package.json` ranges unchanged).
- **CI:** `.github/workflows/main.yml` is now "NI Vale MCP CI" with a single
  read-only `verify` job on `windows-latest`. It installs Vale 3.29.0 through
  Chocolatey, sets `VALE_EXECUTABLE` to the resolved `vale.exe`, and runs build,
  tests, integrity verification, and `npm audit --audit-level=high`. Actions are
  pinned to commit SHAs, `persist-credentials` is disabled, and the TODO-to-Issue
  job was removed. The build step fails if `build/` differs from git.
- **Tests:** `npm test` covers the policy layer, integrity checks, and the
  stdio server. A symlink-escape test is skipped where symlinks are not
  permitted.
- **Documentation:** removed the Streamable HTTP deployment guide from
  `.github/README.md`. HTTP is not implemented in this build.

### Behavior changes

- Only `.md`, `.dita`, and `.xml` are linted. `.txt`, `.adoc`, `.rst`, and
  `.html` now return `UNSUPPORTED_FORMAT`. `.ditamap` is rejected.
- `check_text` requires a trusted configuration.

## Version 0.1.0 - Major refactoring and improvements

### Added

- **Modular architecture:** Split code into separate modules for better maintainability:
  - `src/types.ts` - TypeScript type definitions
  - `src/config.ts` - Configuration management
  - `src/vale-runner.ts` - Vale execution wrapper
  - `src/index.ts` - Main MCP server

- **New tools:**
  - `vale_status` - Check Vale installation with platform-specific instructions
  - `vale_sync` - Download Vale style packages to fix E100 errors
  - `check_file` - Lint files with rich markdown output (replaces `style-text`)

- **CLI options:**
  - `--debug` / `--verbose` / `-v` - Enable debug logging
  - `--help` / `-h` - Show help message
  - `--version` - Show version number

- **Enhanced error handling:**
  - Graceful degradation when Vale is not installed
  - Platform-specific installation instructions (macOS, Linux, Windows)
  - E100 error detection with helpful guidance
  - Vale installation result caching

- **Rich output formatting:**
  - Markdown-formatted results with emojis
  - Severity grouping (errors, warnings, suggestions)
  - Summary statistics
  - Structured metadata for AI consumption

- **Configuration enhancements:**
  - `VALE_CONFIG_PATH` environment variable support
  - Smart config file discovery with priority ordering
  - Config file validation
  - Better default handling with clear warnings

- **Package improvements:**
  - Added keywords for discoverability
  - New scripts: `watch`, `start`, `install:global`, `uninstall:global`
  - Node.js engine requirement (>=22.0.0)
  - License updated to MIT
  - Repository information

- **TypeScript improvements:**
  - Declaration files generation
  - Source maps for better debugging
  - JSON module resolution

- **Documentation:**
  - Comprehensive README with usage examples
  - Tool descriptions with parameters
  - Configuration guide
  - Troubleshooting section
  - Development instructions

### Changed

- Switched from `McpServer` to `Server` class from MCP SDK
- Use `CallToolRequestSchema` and `ListToolsRequestSchema` for handlers
- Improved async/await patterns throughout
- Better startup output with ASCII box
- Enhanced debug logging with timestamps

### Removed

- `style-text` tool (replaced by more useful `check_file`)
- `vale-config-info` tool (functionality merged into `vale_status`)
- `zod` dependency (no longer needed with new architecture)

### Benefits

- **Better maintainability:** Modular code is easier to understand and modify
- **Enhanced user experience:** Rich output, helpful errors, graceful failures
- **More useful tools:** File-based linting and style syncing vs. text strings
- **Professional quality:** CLI options, caching, proper config handling
- **Better for AI assistants:** Clear tool descriptions and structured output

