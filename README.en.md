# Agent Team Hub

[简体中文](README.md) | **English**

Agent Team Hub is a self-hosted collaboration ledger and shared capability library for DSH and other agent harnesses. It brings cross-team work, versioned deliverables, human acceptance, agent execution records, and shared capabilities into one workspace.

The repository is open source under the [MIT License](LICENSE). Check [pyproject.toml](pyproject.toml) for the version in your checkout. Some features below first appear in the 0.6.0 candidate and are explicitly marked **0.6.0+**. DSH, its board integration, and Superagent are optional; other harnesses can connect through the generic interfaces.

> The web interface and the linked in-depth documentation are currently in Chinese. The [cross-harness guide](docs/cross-harness.md) and [host verification record](docs/harness-host-verification.md) describe the supported configuration and verified environments.

## Agent Team Hub at a glance

[![Agent Team Hub overview: a requesting team creates work in Hub, a receiving team accepts and completes it, and a named reviewer accepts or returns the delivery; parallel pipeline steps converge after their predecessors pass review](docs/images/readme-overview.en.svg)](docs/images/readme-overview.en.svg)

Start with the requesting team, Hub, and receiving team at the top, then follow the delivery and review flow, parallel pipeline, and shared capabilities below.

[View full size](docs/images/readme-overview.en.svg) · [Architecture documentation](docs/architecture.md) (Chinese)

## What you can do

- Create, accept, start, transfer, cancel, and track work across teams, including progress and blockers.
- Complete a delivery cycle with explicit acceptance criteria, versioned deliverables, and a named reviewer. A new delivery supersedes an older one awaiting review.
- Publish workflow templates and create cross-team pipelines. Independent steps can run in parallel; a downstream step waits until all required predecessor deliverables are accepted.
- Return work for revision, roll back across steps, reassign rejected work, pause, resume, or cancel a pipeline. Each step round has a fixed context; old rounds cannot submit or review a new delivery.
- Connect a compatible DSH board and reconcile linked cards with Hub status. Authenticated commands submit acceptance, progress, delivery, and review actions to Hub, while local content and Superagent task state remain separate.
- Explicitly enable agent dispatch for individual members and pipelines, using Superagent or local Codex, Claude Code, or OpenCode V2 executors. A successful run still requires delivery and review.
- Connect other boards or executors through the generic protocol, using an in-process Node interface or cross-language JSON-RPC over stdio. Supported start, status, cancellation, and recovery operations depend on the adapter's actual capabilities.
- Track dependencies, local to-do bindings, and agent runs. A successful run is execution evidence; it does not finish the business item.
- Publish metadata for six capability types and immutable text-based version packages. Share pinned Skills and scripts and maintain team tool sets.
- Access the same service through the Chinese web UI, CLI, HTTP API, standard MCP stdio server, or optional DSH plugin. DSH is not required for MCP-based collaboration.
- Install pinned shared Skills into the project discovery directories of Claude Code, Codex, or OpenCode, and install and explicitly run shared scripts through the generic CLI.
- Run a single-instance SQLite service with idempotent writes, version conflict detection, event cursors, and database/attachment backups.

Hub does not provide model accounts or a remote execution cluster. Automatic dispatch is off by default. Before launching, the built-in executors install and verify pinned files in a separate workspace for each dispatch; they do not start if files are missing or validation fails. OpenCode can discover Skills in that workspace, but other capability packages are not automatically registered as MCP servers, plugins, or applications. On Windows, CLI stop confirmation checks the supervised process group. Supported Superagent versions can confirm that DSH-managed execution resources exited; older or unverifiable runs still require manual checks.

See [pipeline workflows](docs/pipeline-workflows.md) for workflow and API examples.

## Scope and collaboration

Hub stores the shared record of work items, pipelines, deliverables, reviews, execution evidence, and capability versions. Members use different entry points to access the same service; local boards and executors connect through optional adapters. Starting, cancelling, and recovering runs depend on the actual host and adapter. A cancellation request does not itself confirm that a run has stopped.

For example, steps A and B can run in parallel when neither has a prerequisite. A step C that depends on both is activated only after both deliverables pass review. Ordinary collaboration items do not require a pipeline template, but still follow the accept, work, deliver, and review cycle. An agent can be started explicitly during processing. **A successful agent run does not automatically submit a deliverable or approve it.** Pipeline executors and reviewers must use different accounts; arrange human confirmation in the host when reviewing via MCP.

**0.6.0+** adds project collaboration modes. An administrator can create a free-collaboration project or a within-team project under connection settings. In a within-team project, ordinary items and new pipelines can only be assigned to the initiating member's team; free-collaboration projects can use any team. Changing a project's mode does not rewrite historical items or existing pipeline role bindings, but constrains subsequent reassignment and transfers.

**0.6.0+** also supports choosing an individual in the receiving team when creating an item. The recipient can accept it or return it with a reason; until acceptance, responsibility remains with the initiating team. If no individual is selected, the receiving team accepts and assigns the work. The sender can reassign a returned item. Source materials can include uploaded attachments, pasted screenshots, and HTTP(S) links; the maximum size of each attachment is 20 MiB.

**0.6.0+** workflow templates can make each step follow the receiving team's tool set or pin specific versions of shared tools. A pinned selection with no tools means that step uses no team tool set. A rejected review creates a new step round; affected later steps can also be rolled back and redone. See [pipeline workflows](docs/pipeline-workflows.md) for details.

The current deployment model is a trusted team using member tokens against one SQLite instance and an attachment directory. SSO, fine-grained project visibility, and member-token rotation are not provided. Verify each host and version separately; see the [adapter protocol](docs/adapter-protocol-v1.md) and [host verification record](docs/harness-host-verification.md).

## Quick start

You need Python 3.11+. Building the web UI from source and using the CLI require Node.js 22+. The DSH plugin requires Node.js 24.9+ and supports `0.2.2-rc.1` through `0.2.2-rc.5`. The current tool plugin was verified in isolated Windows profiles on rc.1, rc.3, and rc.5. A source distribution with a prebuilt UI can start the service without a Node build.

Clone the repository and enter its directory:

```bash
git clone https://github.com/vHao11/agent-team-hub.git
cd agent-team-hub
```

### Use another agent harness

Connect to your team's existing Hub or start your own service as described below; DSH is not required. After installing the project's `[mcp]` extra, generate a host configuration fragment:

```powershell
$env:TEAMHUB_TOKEN = "<member-token>"
.venv\Scripts\python.exe -m teamhub.harness_config --harness claude-code --url http://127.0.0.1:8765 --output teamhub-mcp.fragment.json
```

Supported `--harness` values are `claude-code`, `codex`, `opencode` (V2), `opencode-v1`, and `generic`. Codex receives TOML; the others receive their respective JSON formats. Merge the fragment into the host configuration; the generator will not overwrite an existing output file. The fragment does not contain the actual token. Desktop or generic clients can use `--connection-file` instead.

After connecting, call `hub_context` to verify the identity. See [cross-harness setup](docs/cross-harness.md) for configuration, Skill installation, and an end-to-end collaboration example; see [host verification](docs/harness-host-verification.md) for the actual client verification scope.

### Install into an existing DSH installation on Windows

From the project root, replace the path below with your DSH launcher:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-dsh.ps1 -DshPath "C:\path\to\dsh.cmd" -Profile web
```

The installer checks the existing version and profile, installs project dependencies, starts a local Hub, verifies the identity, installs the plugin, and saves the connection configuration. It reuses the existing workspace and does not recreate the profile or upgrade DSH. Restart the same DSH profile, then call `teamhub_status`.

This also requires Python 3.11+, Node.js 24.9+, and the pnpm used by the existing DSH plugin manager. See [Windows DSH installation](docs/dsh-installation.md) for the Windows ZIP build, parameters, and repeat runs. Verify upgrades to existing production profiles in the target environment.

### Start on Windows PowerShell

From the project root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1 -Demo
```

Open **http://127.0.0.1:8765**. The demo includes trading, clearing, and quality-assurance teams, six collaboration items, and three sample capabilities. Demo mode remains visibly marked, and you can switch demo identities in the connection settings.

With the demo server running, run `node examples/cross-team-rework.mjs` in a second terminal from the repository root. A deterministic clearing-team executor summarizes the sample logs. The QA demo account opens the report, requests the source line for the reconnect warning, then opens and approves the revised report. The command prints the work item number and both downloaded report paths. Sign in as 许安 to inspect both deliveries and the original review in the web interface. The demo runs without a model key.

To create a separate non-demo workspace:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1 -DataDir .\.teamhub
```

The administrator token is printed in the terminal on first initialization. Paste it into the web connection settings. The administrator can create teams and members, who connect using their own tokens. Keep demo and non-demo data directories separate.

### Start on Linux or macOS

```bash
bash scripts/start.sh --demo
# Non-demo workspace: bash scripts/start.sh --data-dir .teamhub
```

The scripts install the tested direct Python dependency versions from `constraints-tested.txt`. They install frontend dependencies and build the UI only when `web/dist` is absent. After changing frontend source, rebuild explicitly with `cd web && npm ci && npm run build`.

### Manual installation

```bash
python -m venv .venv
# Windows: .venv\Scripts\Activate.ps1
# Linux/macOS: source .venv/bin/activate
python -m pip install -e '.[mcp,dev]'
cd web
npm ci
npm run build
cd ..
python -m teamhub serve --demo --port 8765
```

To initialize a non-demo workspace for the first time:

```bash
python -m teamhub init --data-dir .teamhub --name 'Administrator' --team-name 'Engineering'
python -m teamhub serve --data-dir .teamhub
```

For frontend development, run `cd web && npm run dev` in a second terminal. Vite proxies `/api` to port 8765.

## Connect DSH and other harnesses

See [cross-harness setup](docs/cross-harness.md) for a quick start, [adapter protocol v1](docs/adapter-protocol-v1.md) for discovery and examples, and [package integration](packages/INTEGRATION.md) for package installation and DSH loading.

```bash
# CLI: set TEAMHUB_URL and TEAMHUB_TOKEN first
node packages/cli/bin/teamhub.mjs --help

# MCP stdio server: uses the same environment variables
python -m teamhub.mcp_server
```

`packages/dsh-plugin` registers DSH tools backed by the shared API. With a compatible `dsh-todo-kanban` service, it can link and synchronize pipelines. Other board and executor adapters can be configured explicitly. The optional Superagent adapter has fixed-directory and stop-confirmation limitations; see the [adapter protocol](docs/adapter-protocol-v1.md). For existing installations, see [backup, upgrade, and rollback](docs/adapter-upgrade.md).

Interactive HTTP API documentation is available at **http://127.0.0.1:8765/docs**. Business reads and writes use bearer identity tokens; health checks and the explicit demo identity entry point are exceptions. See the [implementation contract](docs/implementation-contract.md) for dynamic item operations.

Existing `distributions/` and `dist/` artifacts may represent older code. Build and verify release candidates from the intended source version before distributing them.

## Business rules

Items follow `open → accepted → active → review → done` and can be cancelled before completion. A blocker is recorded separately from the business state. Responsibility remains with the initiating team until the recipient accepts the item or a transfer.

Each write uses a stable `operation_id`; item updates also provide `expected_version`. Reuse the operation ID for retries of the same request, and use a new ID if the content changes. A stale item version or reuse of an operation ID with different content returns HTTP 409.

A deliverable freezes the current `spec_revision`. Review applies to the current deliverable and current criteria; changing criteria or submitting a new delivery prevents an old one from being accepted by mistake. Only the named reviewer can accept or return a delivery; administrator status alone does not grant review authority.

Pipeline steps follow the same rules and require different executor and reviewer accounts. Step writes also require the current round ID and pipeline generation. A return creates a new round; an accepted review creates the next step's item. Account separation alone does not prove human review, so host-side confirmation is needed for MCP review operations.

Run records include a `dispatch_id`, client instance, input snapshot, pinned capability versions, and event sequence. An unknown result still occupies the execution slot; repeated clicks or another machine cannot start the same item in parallel. Cancellation requires executor confirmation, and event synchronization does not trigger execution.

## Data and backup

Each service uses one data directory containing `teamhub.db` and `artifacts/`. Clients access the same service over HTTP rather than sharing a SQLite file on a network drive. For team deployment, run the service on an internal host behind an HTTPS reverse proxy. The default listener is local only.

```bash
python -m teamhub backup --data-dir .teamhub --output backups/teamhub-backup.zip
```

The backup uses an online SQLite snapshot and copies the immutable attachments referenced by that snapshot. To restore, stop the service, extract the backup to a new directory, and start with that directory as `--data-dir`. The backup contains identities and operation receipts and should be protected like the original data directory.

Schema upgrades depend on the checked-out version: 0.5.x migrates schema v1 to v2; the **0.6.0 candidate** migrates v1 or v2 to v3. In 0.6.0, existing projects default to free collaboration, and existing items have no source materials; hashes are not retroactively calculated for old attachments. Before upgrading, take an independent backup. To return to an older version, stop the service and restore the pre-upgrade backup to a new directory.

The identity table stores token digests. The idempotency receipt for member creation retains the initial token distribution result; ordinary bootstrap, list, and event responses do not return tokens.

## Project structure

| Path | Contents |
|---|---|
| `server/teamhub/` | FastAPI service, SQLite transactions, domain rules, MCP stdio, and host configuration generation |
| `web/` | React, TypeScript, and Vite web workspace (Chinese UI) |
| `packages/client/` | Framework-free Node HTTP client, local bridge, and capability installation |
| `packages/cli/` | Cross-harness CLI |
| `packages/dsh-plugin/` | DSH bundle, tool registration, and optional adapters |
| `examples/` | Installable Skills and runnable scripts |
| `tests/` | Behavior tests using HTTP and SQLite |
| `docs/` | Architecture, contracts, Windows startup, validation, and integration gaps |

## Validation and contributing

```bash
python -m pip install -e '.[mcp,dev]'
python -m pytest
cd web
npm ci
npm run build
```

**0.6.0+** adds the following browser UI tests:

```bash
# From web/
npx playwright install chromium
npm run test:ui:workflows
npm run test:ui:items
npm run test:ui:catalog
```

The browser tests use a separate demo database and Playwright's Chromium by default. Set `TEAMHUB_TEST_PYTHON` to choose the project Python or `TEAMHUB_CHROME` to use an existing Chrome. On Linux, `npx playwright install --with-deps chromium` can install browser dependencies.

See [integration tests](packages/INTEGRATION.md), the [validation record](docs/acceptance.md), and [contribution guidelines](CONTRIBUTING.md). This is an independent implementation. Integrating another harness through the shared interfaces does not imply that an automatic executor for that host has been implemented or verified. See [adapter protocol v1](docs/adapter-protocol-v1.md) for dispatch and stop-confirmation limits and [host verification](docs/harness-host-verification.md) for the environments actually checked.

Licensed under the [MIT License](LICENSE). See [architecture](docs/architecture.md) and [integration gaps](docs/integration-gaps.md) for the implementation scope and remaining work.
