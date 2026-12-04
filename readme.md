# Vale MCP Server (NI build)

`@ni/vale-mcp` exposes [Vale](https://vale.sh/) prose linting through the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/). This NI build runs as a local **stdio** server for desktop MCP clients that launch a local process.

> **Not implemented in this build:** Streamable HTTP and any other network transport. The server has no HTTP entry point, no HTTP authentication, and no remote access control. Do not expose it over a network. A remote deployment needs a separate, reviewed design.

This project is a fork of an upstream open-source project. See [Credits and license](#credits-and-license) and [.github/UPSTREAM.md](.github/UPSTREAM.md).

## Contents

- [Overview](#overview)
- [Security model](#security-model)
- [Supported file extensions](#supported-file-extensions)
- [Requirements](#requirements)
- [Install and build](#install-and-build)
- [Configure the trusted Vale executable and configuration](#configure-the-trusted-vale-executable-and-configuration)
- [Connect an MCP client](#connect-an-mcp-client)
- [Tools](#tools)
- [Verify package integrity](#verify-package-integrity)
- [Development and verification](#development-and-verification)
- [Troubleshooting](#troubleshooting)
- [Residual risks and deployment controls](#residual-risks-and-deployment-controls)
- [Credits and license](#credits-and-license)

## Overview

The server gives an AI assistant three capabilities, plus a status check:

- `check_file` lints a file inside an approved workspace root.
- `check_text` lints text supplied in the tool call.
- `vale_sync` downloads approved Vale style packages for the trusted configuration.
- `vale_status` reports whether the trusted Vale executable is available.

Features:

- File and text linting with Vale's native rule engine.
- Trusted configuration and executable. The server does not select either from caller input.
- Markdown results grouped by severity, with line, column, rule, message, and suggestion.
- Actionable errors with stable `error_code` values.

## Security model

The server is designed to lint, not to change anything.

**The Vale MCP server does not perform:**

- File editing or file creation in the workspace.
- Git commits, Git pushes, or pull request creation.
- Arbitrary command execution. Vale is the only child process, and it runs without a shell.
- Caller-selected executables, caller-selected output paths, or MCP resources and prompts.

**Controls implemented in this build:**

- **Workspace restriction.** `check_file` reads only files whose resolved path is inside an approved root. The default root is `C:\dev` on Windows. Add roots with `VALE_MCP_ALLOWED_ROOTS`. Entries must be absolute paths, separated by the platform path delimiter (`;` on Windows, `:` elsewhere). An invalid entry stops the server at startup. Paths outside the roots return `OUTSIDE_WORKSPACE`. Symbolic links are resolved before the check.
- **Single-read linting.** `check_file` opens the authorized file once, checks that it is a regular file, enforces a size limit on that same handle, and passes the bytes to Vale on stdin. Vale does not reopen the path after authorization.
- **Trusted configuration.** One `.vale.ini` is used for every tool. The server uses `VALE_CONFIG_PATH` when it points to a readable file. Otherwise it uses the `.vale.ini` in the server's working directory. There is no upward search and no fallback when `VALE_CONFIG_PATH` is invalid. A caller-supplied `config_path` is accepted only when it matches the trusted configuration. Any other value returns `CONFIG_NOT_PERMITTED`. Only top-level `StylesPath` and `Packages` are read. A `[DEFAULT]` section (any letter case) that sets either key is refused with `CONFIG_NOT_PERMITTED`, and Vale runs with `--no-global`, so a user-level Vale configuration is ignored.
- **Trusted Vale executable.** The server does not search `PATH`. `VALE_EXECUTABLE` must be an absolute path to a file named `vale` or `vale.exe`. If it is missing or invalid, the server fails closed with `EXECUTABLE_NOT_CONFIGURED` or `EXECUTABLE_NOT_TRUSTED`. Before each lint or sync, the server runs `--version` and requires exactly the approved version, `3.29.0`. Any other version is refused. The server also reports the file's SHA-256 in `vale_status`, for information only. It does not compare the hash against a value.
- **Shell-free execution.** Vale runs with an argument array and no shell. File names and text are never interpreted by a shell.
- **Restricted child environment.** Vale receives only an allowlist of variables, such as `PATH`, `TEMP`, and proxy settings. `VALE_MCP_*` variables and other secrets are not passed to it.
- **Bounded execution.** Vale runs under timeouts. Output and input sizes are limited.
- **`vale_sync` restrictions.** Packages come only from the `Packages` key of the trusted configuration. Each entry must be a plain library name, or an `https://` URL with no embedded credentials. Styles are written only inside the styles directory of the trusted configuration. Details are in [`vale_sync`](#vale_sync).
- **Format allowlist.** Only the extensions in [Supported file extensions](#supported-file-extensions) are linted. Matching is case-insensitive.
- **Artifact integrity.** Each build writes `build/integrity.json`. `--verify-integrity` checks the build against it. See [Verify package integrity](#verify-package-integrity).

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `VALE_EXECUTABLE` | Yes | Absolute path to the approved Vale executable (`vale` or `vale.exe`), version 3.29.0. |
| `VALE_CONFIG_PATH` | Recommended | Absolute path to the trusted `.vale.ini`. If unset, the server uses `.vale.ini` in its working directory. |
| `VALE_MCP_ALLOWED_ROOTS` | No | Extra absolute roots for `check_file`, separated by the path delimiter. |

The server has no environment settings for `vale_sync` packages. Packages are defined only in the trusted `.vale.ini`.

## Supported file extensions

The allowlist is defined once in `src/security.ts` (`LINTABLE_EXTENSIONS`). Matching is case-insensitive, so `NOTES.TXT` and `topic.Dita` are accepted.

| Extension | Status | Notes |
| --- | --- | --- |
| `.md` | Supported | Native Vale Markdown handling. |
| `.dita` | Supported | Linted with `dita = md` in the `[formats]` section of the trusted configuration. |
| `.ditamap` | Supported | Linted only when the trusted configuration has `ditamap = html` in `[formats]` and a `[*.ditamap]` section. Without that section, Vale reports no checks. |
| `.xml` | Supported | Vale's XML handling may need `xsltproc` on the MCP host. A missing dependency can appear as an E100 error. |
| `.txt` | Supported | Native Vale plain-text handling. |

Verified with synthetic content that contains a known rule violation. The test checks that Vale reports the expected finding for each format and extension case.

Rejected with `UNSUPPORTED_FORMAT`: `.adoc`, `.rst`, `.html`, `.docx`, `.png`, `.svg`, and any other extension.

Not in scope: image processing and OCR, and document converters. The server does not run converters and does not install them.

## Requirements

- Node.js 22 or later and npm.
- Vale CLI 3.29.0, the only approved version. The server refuses other versions.
- An approved Vale 3.29.0 executable on the MCP host. The approval comes from your organization's trusted source. The server does not download Vale.
- A trusted Vale configuration (`.vale.ini`), with the styles and packages it references. Packages can be synced with `vale_sync` or by an administrator.
- Network access from the MCP host to approved package sources, only when running `vale_sync`.
- Windows: the `C:\dev` workspace root must exist and be readable by the account that runs the server, or `VALE_MCP_ALLOWED_ROOTS` must list the folders that contain your files.

DITA Open Toolkit (DITA-OT) is not required. Vale lints `.dita` and `.ditamap` files directly. It does not call DITA-OT for the approved configuration.

## Install and build

This package is private (`"private": true`) and is not published to the public npm registry. Do not install it with `npx vale-mcp@latest` or any other upstream package name. Those commands install a different project. Use the NI-approved source described below.

1. Obtain the source from the NI repository at the approved commit or release tag.
2. Install the exact dependencies from the lockfile, without running install scripts:

   ```sh
   npm ci --ignore-scripts
   ```

3. Build. The build also writes `build/integrity.json`:

   ```sh
   npm run build
   ```

4. Confirm the build against its manifest:

   ```sh
   npm run verify-integrity
   ```

The entry point is `build/index.js`. Its binary name is `ni-vale-mcp`. Use `node build/index.js` in client configuration. Do not install a global `vale-mcp` command from an upstream package.

Command-line options:

```sh
node build/index.js --help
node build/index.js --version
node build/index.js --debug
node build/index.js --verify-integrity
```

Keep standard output reserved for MCP messages. The server writes status and diagnostics to standard error.

## Configure the trusted Vale executable and configuration

This section is for NI administrators.

### 1. Install and approve Vale

1. Install Vale 3.29.0 on the MCP host. On Windows, Chocolatey is the approved method for this build:

   ```powershell
   choco install vale --version 3.29.0 --yes
   ```

   Other installation methods are in the Vale documentation: <https://vale.sh/docs/vale-cli/installation/>. Use your organization's approved source.
2. Record the absolute path to the installed `vale.exe` (Windows) or `vale` binary. With Chocolatey it is typically `C:\ProgramData\chocolatey\lib\vale\tools\vale.exe`.
3. Confirm the version:

   ```powershell
   & "C:\ProgramData\chocolatey\lib\vale\tools\vale.exe" --version
   ```

   The output must report `3.29.0`. The server checks this before every lint or sync.

Chocolatey version pinning is not a cryptographic integrity check. The administrator must verify the package source. Optionally, compute the file's SHA-256 with `Get-FileHash -Algorithm SHA256` and record it with the approved install. `vale_status` reports the SHA-256 for comparison, but the server does not enforce it.

### 2. Set the server environment

Set the executable and configuration in the MCP client configuration or the service environment. Do not hardcode a user-specific installation path in the repository.

```json
{
  "mcpServers": {
    "vale": {
      "command": "node",
      "args": ["C:/path/to/Vale-MCP/build/index.js"],
      "env": {
        "VALE_EXECUTABLE": "C:/ProgramData/chocolatey/lib/vale/tools/vale.exe",
        "VALE_CONFIG_PATH": "C:/path/to/approved/.vale.ini"
      }
    }
  }
}
```

If `VALE_EXECUTABLE` is missing, empty, relative, not a file, not named `vale` or `vale.exe`, or reports a version other than 3.29.0, the server does not start Vale. Tools return `EXECUTABLE_NOT_CONFIGURED` or `EXECUTABLE_NOT_TRUSTED`, and `vale_status` reports the reason.

### 3. Configure Vale

The trusted `.vale.ini` must be readable by the server account. A minimal example:

```ini
StylesPath = styles
Packages = Microsoft

[formats]
dita = md
ditamap = html

[*]
BasedOnStyles = Microsoft

[*.ditamap]
BasedOnStyles = Microsoft
```

`StylesPath` is resolved relative to the configuration file. The styles directory must stay inside the directory of the trusted configuration. `vale_sync` writes only there. Put path-scoped rules in sections such as `[docs/*.md]`; those section patterns are matched against paths relative to the configuration directory.

The approved NI configuration for testing is `C:\dev\tridioff_eszegedi\.vale.ini`. Use it through `VALE_CONFIG_PATH`. Do not copy it into the repository, and do not edit it through this server.

## Connect an MCP client

Use stdio only. Configure the client to launch Node with the built entry point. Use absolute paths.

Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json` on Windows):

```json
{
  "mcpServers": {
    "vale": {
      "command": "node",
      "args": ["C:/path/to/Vale-MCP/build/index.js"],
      "env": {
        "VALE_EXECUTABLE": "C:/ProgramData/chocolatey/lib/vale/tools/vale.exe",
        "VALE_CONFIG_PATH": "C:/path/to/approved/.vale.ini"
      }
    }
  }
}
```

VS Code (GitHub Copilot), in user or workspace settings:

```json
{
  "github.copilot.chat.mcp.servers": {
    "vale": {
      "command": "node",
      "args": ["C:/path/to/Vale-MCP/build/index.js"],
      "env": {
        "VALE_EXECUTABLE": "C:/ProgramData/chocolatey/lib/vale/tools/vale.exe",
        "VALE_CONFIG_PATH": "C:/path/to/approved/.vale.ini"
      }
    }
  }
}
```

After you change the configuration, restart the client. In VS Code, run `/mcp` in Copilot Chat to confirm that the Vale tools are listed.

Cursor and other MCP clients use the same `command`, `args`, and `env` fields in their own MCP configuration file.

Oxygen Web Author and AI Positron: the server's stdio `command`, `args`, and `env` entries are not supported there. Their MCP configuration is administered on the Web Author deployment. Remote deployment is not available in this build (see the note at the top of this file).

## Tools

The server exposes four tools. It exposes no resources and no prompts.

### `vale_status`

Reports whether the trusted Vale executable is configured, verified, and runnable. It returns the version on success. On failure it returns the reason and installation guidance.

No inputs.

### `check_file`

Lints one file.

- `path` (required): absolute path to the file. It must be inside an approved root.
- `config_path` (optional): must match the trusted configuration when supplied.

Returns Markdown results grouped by severity (errors, warnings, suggestions) and structured metadata.

Example prompts:

- "Check `C:\dev\docs\guide.md` with Vale."
- "Lint `C:\dev\topics\install.DITA` for style issues."

Errors: `OUTSIDE_WORKSPACE`, `FILE_NOT_FOUND`, `NOT_A_FILE`, `UNSUPPORTED_FORMAT`, `OUTPUT_LIMIT` (file too large), `NO_TRUSTED_CONFIG`, `CONFIG_NOT_PERMITTED`, and the executable errors.

### `check_text`

Lints text sent in the tool call. It does not touch the file system.

- `text` (required): the content to check.
- `text_file_ext` (optional): one of the supported extensions, with or without a leading dot, for example `md`, `.dita`, or `.TXT`. Other values return `UNSUPPORTED_FORMAT`. Omit it to let Vale apply its default handling for text input.
- `config_path` (optional): must match the trusted configuration when supplied.

Returns Vale's evaluation results as structured output.

Example prompt: "Check this paragraph as Markdown: [text]".

### `vale_sync`

Runs `vale sync` for the trusted configuration to download style packages. Use it when Vale reports missing styles (E100).

- `config_path` (optional): must match the trusted configuration when supplied. Other paths are rejected.

Restrictions:

- Packages come only from the `Packages` key of the trusted `.vale.ini`. The server does not accept package names or URLs from the caller or from environment variables.
- Each package must be a plain library name, or an `https://` URL with no embedded credentials and an optional `#sha256:<64 hex>` fragment. Local paths, `http://`, and `../` are rejected.
- A plain library name is refused if a local file or directory with that name (or `<name>.zip`) exists in the configuration directory. Vale would otherwise resolve it as a local path.
- Vale 3.29.0 cannot be told to skip packages requested by another package's own configuration. After the sync, any such nested configuration is removed from the styles directory and the sync reports failure. The nested package has already been downloaded by then.
- Styles are written only inside the styles directory of the trusted configuration. The destination is checked before the command runs.
- The server does not send document content. It runs `vale sync` with the trusted configuration, and no document text is passed to it.
- It runs the trusted Vale executable without a shell, with the restricted child environment.

Run it only when the configuration is trusted and the network path to the package source is approved. Do not run it from an untrusted client. See the residual risks below for what cannot be observed.

## Verify package integrity

`build/integrity.json` lists the SHA-256 hash of every file in `build/`. `npm run verify-integrity` (or `node build/index.js --verify-integrity`) compares the files on disk with that manifest. It reports any modified, missing, or unlisted file.

This check detects accidental or unauthorized changes after the build. It is not an independent signature. The manifest is generated by the same build that produced the files, so an attacker who can rewrite `build/` can also rewrite the manifest.

To verify a release:

1. Obtain the source at the exact NI commit or release tag. Check that the commit is approved.
2. Verify the checksum of the release archive against a value published outside the package, through an approved channel.
3. Run `npm ci --ignore-scripts`, `npm run build`, and `npm run verify-integrity`.
4. Compare the `build/integrity.json` you generated with the approved copy, if your process keeps one.

Dependencies are pinned exactly in `package.json`, and `package-lock.json` matches them. Use `npm ci`, not `npm install`, so the lockfile is enforced. `npm audit` reports vulnerabilities in the lockfile.

Not implemented in this repository: GitHub release attestations, signed release artifacts, and an organization-level signature check. These need GitHub organization settings or release credentials. They are listed under [deployment controls](#residual-risks-and-deployment-controls).

## Development and verification

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run verify-integrity
npm audit
```

`npm test` builds the project and runs the tests in `test/`. Tests that need Vale require the trusted executable. Set it for the test run:

```powershell
$env:VALE_EXECUTABLE = "C:\ProgramData\chocolatey\lib\vale\tools\vale.exe"
npm test
```

Tests that need Vale are skipped when no trusted executable is configured.

Known skipped test: the symlink-escape test (`resolveAuthorizedFile rejects a symlink that points outside the approved roots`). It needs permission to create symbolic links. On Windows, that means an administrator shell or Developer Mode. The test skips on `EPERM` rather than changing security settings. To run it in an authorized environment, enable symlink creation for the account, then run `npm test` again and confirm the test passes rather than skips.

Project structure:

```
Vale-MCP/
├── src/
│   ├── index.ts         # MCP server, tool registration, error mapping
│   ├── security.ts      # Format allowlist, workspace, config, executable, sync policy
│   ├── vale-runner.ts   # Shell-free Vale execution with restricted environment
│   ├── config.ts        # Trusted configuration resolution
│   ├── identity.ts      # NI server identity
│   ├── integrity.ts     # Build manifest verification
│   └── types.ts         # TypeScript type definitions
├── scripts/
│   └── write-integrity-manifest.mjs  # Generates build/integrity.json
├── test/                # Node test runner suites
├── build/               # Compiled JavaScript and integrity manifest (generated)
├── .github/             # CI workflow, contributing, security, and upstream notes
├── package.json
├── package-lock.json
└── tsconfig.json
```

Continuous integration (`.github/workflows/main.yml`) builds the project, checks that the committed `build/` output matches the build, and checks for untracked files in `build/`. Its runner does not install Vale, so the Vale-dependent tests are skipped there. Run `npm test` with a trusted Vale executable on a machine that has one. Do not add an unapproved binary download to CI.

## Troubleshooting

| Symptom or code | Cause and fix |
| --- | --- |
| `EXECUTABLE_NOT_CONFIGURED` | `VALE_EXECUTABLE` is missing or empty. Set it to the approved Vale 3.29.0 path. |
| `EXECUTABLE_NOT_TRUSTED` | The path is not an absolute file named `vale` or `vale.exe`, or it does not report version 3.29.0. Check the path and the installed version. |
| `NO_TRUSTED_CONFIG` | No readable `.vale.ini` was found. Set `VALE_CONFIG_PATH` to an absolute path. |
| `CONFIG_NOT_PERMITTED` | A `config_path` was supplied that does not match the trusted configuration. Remove it or use the trusted path. |
| `OUTSIDE_WORKSPACE` | The file is outside `C:\dev` and `VALE_MCP_ALLOWED_ROOTS`. Move the file or add an approved root. |
| `UNSUPPORTED_FORMAT` | The extension is not on the allowlist. See [Supported file extensions](#supported-file-extensions). |
| `PACKAGE_NOT_APPROVED`, `DESTINATION_NOT_APPROVED` | `vale_sync` rejected a package source or destination. Packages come from the trusted `.vale.ini` `Packages` key, so fix the trusted configuration after review. |
| `EXECUTION_FAILED` | Vale reported a fatal error. The message includes Vale's error text. |
| `TIMEOUT`, `OUTPUT_LIMIT` | Vale ran too long, or the file or output exceeded a limit. Split large content. |
| E100, "The path ... does not exist" | Styles are missing. Run `vale_sync`, or run `vale sync` as the service account. Check `StylesPath`. |
| E100 for `.xml` files | `xsltproc` may be missing on the MCP host. Install it through your approved process. |
| `--verify-integrity` fails | Files in `build/` differ from `build/integrity.json`. Rebuild from the approved source, or reinstall from the approved release. |
| Server exits at startup with a root error | A `VALE_MCP_ALLOWED_ROOTS` entry is not an absolute path or does not exist. The server fails closed. |

## Residual risks and deployment controls

**Implemented and verified by the test suite**

- Workspace restriction, format allowlist (case-insensitive), trusted configuration, and config path matching.
- Fail-closed trusted executable: no PATH lookup, and a required version check (3.29.0) before every lint or sync.
- Shell-free execution with a restricted child environment.
- `vale_sync` package and destination restrictions (unit-level tests, offline).
- Lint of each supported format with a known rule violation (`.md`, `.dita`, `.ditamap`, `.xml`, `.txt`, and uppercase variants).
- Single-read `check_file` path with stdin input.

**Implemented but not fully verified**

- The symlink-escape test is skipped on this Windows host (`EPERM`). The protection is implemented, but its test has not run here.
- `vale_sync` against a real package source has not run. It needs explicit approval before any network download. Its egress cannot be observed from this environment, so zero egress is not claimed.
- Nested package requests are detected only after download.
- The file-access re-check after open narrows the symlink and junction race window but is not a kernel-level guarantee. A local attacker with write access to the authorized roots can still change path components between checks.

**Requires deployment controls**

- An approved Vale 3.29.0 installation on the MCP host, installed from an approved source. Chocolatey version pinning is not a cryptographic check, so the administrator must verify the package. The server does not verify the executable's publisher or signature.
- Running the server under a dedicated low-privilege service account, without write access to workspace files.
- Restricting outbound network access to approved package hosts, if `vale_sync` is used.
- A release process that publishes checksums through an independent channel. GitHub release attestations or artifact signing need organization settings and release credentials.
- Branch protection, required reviews, and restricted publishing for the repository.

**Residual risks**

- **Vale binary swap after startup.** The executable is hashed once per process. A file replaced after that is not detected until the server restarts. Mitigation: restrict write access to the Vale directory.
- **Time-of-check to time-of-use.** The path is authorized before it is read. The file is then opened once and its bytes are sent to Vale, so Vale does not reopen it. A rename in the directory between the path check and the open can still point the open at a different file inside the same tree. Mitigation: keep approved roots writable only by trusted users.
- **Integrity manifest is not a signature.** See [Verify package integrity](#verify-package-integrity).
- **Symlinks.** Symlinks are resolved before the root check. A symlink that changes after the check is covered by the time-of-check risk above.
- **Shared configuration.** Anyone who can write the trusted `.vale.ini` or its styles can change linting behavior. Mitigation: make them read-only for the service account.
- **Caller content.** `check_text` and `check_file` send the content to the local Vale process only. Results are returned to the assistant, which may send them onward under the client's own policies.

## Credits and license

This project is based on an upstream Vale MCP server. Original authors: @chrischinchilla and @theletterf. Upstream origin and attribution are in [.github/UPSTREAM.md](.github/UPSTREAM.md).

MIT License. See [LICENSE](LICENSE) for the full text and copyright notices. Other project policies are in [CONTRIBUTING.md](.github/CONTRIBUTING.md) and [SECURITY.md](.github/SECURITY.md).
