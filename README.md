# Project Migration

Move a Coding project from one machine to another **on the same Pi Roam instance**. Keep the project, conversation history and links. No Git push or direct SSH connection between machines required.

| Action | Files | Project and sessions |
| --- | --- | --- |
| **Move** | Copy into a new folder; keep the original | Switch project defaults and optionally matching sessions |
| **Copy** | Copy into a new folder | Create a sibling project with the original model and privacy flag. No sessions, documents, custom settings or sharing grants are cloned. |
| **Rebind** | Use an existing folder; no transfer | Switch defaults and optionally matching sessions. You verify the contents. |

![The confirmation screen in Pi Roam, showing both paths and a session to move](assets/preview.png)

## Install

On the running Pi, add `git:github.com/bscott/pi-roam-project-mig` under **Plugins → Add plugin**, or run:

```sh
pi-roam plugin install git:github.com/bscott/pi-roam-project-mig
```

Install once on the server, not on every machine. The plugin ID is `bscott.migrate`.

- Pi Roam 1.10 or 1.11, Coding enabled, and two different machines accessible in the project.
- Linux or macOS with `python3` (3.9+) in the machine command PATH. Git is needed at the source to honor Git ignores. Rebind only needs the destination online.
- A signed-in project editor with permission to edit defaults and use the machines. New agents need Work on the destination. Copy also requires permission to create a project and use the destination at the parent.

## Use

1. Back up important work. Stop agents, dev servers, terminals and any other writers. Use only projects and machines you trust.
2. In the Coding sidebar, right-click the project or open **⋯ → Migrate project…**.
3. Choose an action, machine and folder. `~/` refers to the destination account. For Move and Copy, the parent must exist and the final folder **must not** exist.
4. Preview the paths, included size, exclusion count and sessions. Confirm, then keep the page open until the request finishes.
5. Check the new location and `git status`. Restore machine-specific secrets separately, reinstall dependencies and restart services.

For example, use **Move** to take work from `/home/alex/code/site` to `~/code/site` on a laptop. To go back without any new changes, **Rebind** to the original directory. If you edited both copies, reconcile them first: **this is not sync or merge**.

### What changes

The plugin updates the project's own fixed Session defaults. With **Move matching sessions** enabled, it changes visible, editable direct sessions whose default and main conversation still point to the source root. Scratch sessions, other folders, nested projects, archived sessions and independent subagent locations are not retargeted. The counts cover visible direct sessions. A busy session can block the operation. Running processes, forwarded ports, machine uploads and absolute paths in past messages do not migrate.

### What gets copied

- Regular files, empty directories, ordinary file permission bits and relative symlinks without `..`. Directory permissions are private on the new machine. Ownership, timestamps, ACLs, extended attributes and hard-link relationships are not preserved.
- For a standalone Git checkout, `.git` (including the index), staged and unstaged changes and untracked files. Git-ignored content is skipped by default **only when `.git` is at the project root**. Non-Git folders do not interpret ignore files.
- These names stay excluded even with **Include Git-ignored files**: `.env`, `.env.*`, `.ssh`, `.gnupg`, `.aws`, `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `id_rsa`, `id_ed25519`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, `node_modules`, `.venv`, `__pycache__`, `.DS_Store`. This also applies to tracked files, which may appear deleted in the new working tree.
- Special files, absolute or parent-relative symlinks, linked worktrees, shared Git object stores using alternates and nested `.git` entries are unsupported. Use Rebind after preparing those checkouts separately.

**Exclusions are not secret scanning.** Git objects, config, remotes, hooks, committed secrets and other credentials may still transfer. Inspect the source first. Review who can read files through the project and its sessions. Rebind can expose the contents of an existing folder to those readers.

## Verification and recovery

The server uses Pi's machine connections, not a browser upload. It checks access, estimates free space, fingerprints the selected tree, and rechecks the preview on confirmation. It relays the packed data in 1 MiB chunks, verifies the stream and hashes the extracted tree and source again before switching locations. Budget about one uncompressed copy in `/tmp` on the source and two copies on the destination, plus filesystem overhead. Scanning large trees can take time.

- No source deletion or destination merging. If a check fails, inspect any new folder before retrying. A `.pi-migration-incomplete` marker means the copy did not finish verification. Do not work in that folder; retry with a fresh path. Temporary `.pi-mig-*` files in source `/tmp` or the destination parent can remain after a crash or disconnect. They can contain sensitive data.
- Session writes are separate commits, with project defaults last. The plugin attempts to undo completed session writes if a later write fails. This is **not atomic** and cannot guarantee recovery after a disconnect, permission change or server restart. Check project defaults and individual session locations; use Pi's **Change location…** to correct any outliers.
- Don't edit the project or change its settings during migration. There is no filesystem lock, continuous replication, or background resume.

## Development

Use Node.js 26.15.1+ and the machine prerequisites above. Runtime dependencies come from Pi Roam.

```sh
npm ci --ignore-scripts
npm run check
npm test
# Also exercise the project menu and confirmation in headless Chromium:
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/usr/bin/chromium npm test
```

Tests use an isolated Pi Roam server, a second local machine connector and temporary files. They do not touch your running Pi. Linux was tested with Pi Roam 1.10.0 and 1.11.0; real SSH, Radius and macOS transfers still need field testing.

Contributions welcome. Include the Pi version, source and destination platforms, and sanitized reproduction steps in bug reports. Never attach real credentials, archives or private project trees.

[MIT License](LICENSE)
