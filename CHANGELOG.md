# Changelog

## Unreleased - Tool surface reduced to check_file and check_text

### NI-only changes

- **Null Vale exit codes:** a Vale process that ends without an exit code (for
  example, when a signal stops it) now returns `EXECUTION_FAILED` instead of
  lint results. Its stderr is kept in the error message.
- **Removed `vale_sync`:** the server no longer downloads style packages. Run
  `vale --config="<path>" sync` yourself, outside the server, using the trusted
  `.vale.ini`. Removed the package-approval, sync-destination, and nested-package
  post-check code that only the sync path used.
- **Removed `vale_status`:** the tool surface is now exactly `check_file` and
  `check_text`. Its `approved_packages`, `executable_source`, and
  `executable_sha256` output is gone. The startup check still verifies the
  Vale version.
- **E100 guidance:** the error now tells users to run the manual sync command
  and retry `check_file`.
- **Error codes:** `PACKAGE_NOT_APPROVED` and `DESTINATION_NOT_APPROVED` were
  removed.
- **Stable error codes:** the "approved Vale executable is not available"
  response now includes `error_code` (`EXECUTABLE_NOT_CONFIGURED` or
  `EXECUTABLE_NOT_TRUSTED`) again, so clients can branch on it.
- **Bounded source reads:** `check_file` reads at most
  `MAX_LINT_SOURCE_BYTES + 1` bytes from the authorized handle. It no longer
  calls `readFile()` on the whole file.
- **Format list:** `.xml` was removed from the allowlist. XML needs an external
  converter, which this server does not run. The supported formats are `.md`,
  `.dita`, `.ditamap`, and `.txt`.

## Version 0.2.0-ni.1 - NI security hardening (not released)

This version was never tagged or published. It is the implementation proposed
in PR #4. Its package-sync and status tools were removed later; see
[Unreleased](#unreleased---tool-surface-reduced-to-check_file-and-check_text).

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
  The file is re-checked after opening (same device and inode, and the path
  still resolves to the authorized location). This narrows the
  symlink/junction race window but does not remove it entirely.
- **Config:** one trusted configuration. Removed per-file discovery and the
  upward search. An invalid `VALE_CONFIG_PATH` is an error. Tool-supplied
  `config_path` must match the trusted configuration.
- **Style packages (removed from the tool surface):** this version proposed a
  `vale_sync` tool. It was removed before release, so the server does not
  download packages. Administrators run `vale sync` outside the server with the
  trusted `.vale.ini`. Package sources and the styles directory come only from
  that configuration. There are no environment variables for package allowlists.
- **Executable pinning:** `VALE_EXECUTABLE` (absolute path) names the Vale
  executable. The server checks that it reports version 3.29.0. No hash is
  checked, and the proposed status output that reported a SHA-256 was removed.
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

- Lintable formats are `.md`, `.dita`, `.ditamap`, and `.txt`
  (case-insensitive). `.adoc`, `.rst`, `.html`, `.docx`, `.png`, and `.svg` now
  return `UNSUPPORTED_FORMAT`.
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

