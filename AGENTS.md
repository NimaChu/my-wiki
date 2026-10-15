# My Wiki Agent Project

This repository is the runnable My Wiki application, not the user's knowledge vault or merely an installed Agent Skill. `my-wiki-skill/SKILL.md` is the canonical Agent playbook; read its relevant reference instead of copying operational rules here.

## Project Map

- `scripts/`: CLI, capture, extraction, and knowledge-maintenance services.
- `assets/dashboard/`: web application and local HTTP service.
- `deploy/`: optional deployment configurations; do not assume the public site runs inside a container.
- `tests/`: application and workflow contracts.
- `my-wiki-skill/`: optional adapter for Agents in other workspaces, plus the canonical workflow references.
- The selected vault is separate from this repository. It owns `index.md`, `log.md`, `concepts/`, `references/`, `notes/`, templates, and `.my-wiki/` runtime state. Resolve its actual path and local/remote mode with the Skill's `where` command; never infer it from this checkout.

## Knowledge Lifecycle

A quick note is a local draft under `notes/`, not a Concept or Reference. Creating/importing a note, or exporting a Viki conversation to one, does not ingest it. Only an explicit Add to Inbox action submits the saved note and its images for capture. See [Quick notes](my-wiki-skill/references/quick-notes.md).

Capture preserves an original and creates a Reference. Extraction and quality gates put it in the maintenance queue: repair evidence problems when needed, then distill reusable entities into atomic Concepts, link them back to References, and assign broad knowledge galaxies. Query Concepts first and verify important claims against References. The Dashboard exposes the graph, document library, queue, notes, and Viki; galaxy packages support sharing. See the Skill's [workflows](my-wiki-skill/references/workflows.md) and [knowledge model](my-wiki-skill/references/knowledge-model.md).

Use native OKF terms: **Concept**, **Reference**, and **original**. Historical command names may still say `wiki`, `raw`, or `universe`; these do not imply old `wiki/` or `raw/` directories.

## Route Requests

1. **Knowledge operation:** For capture, quick notes, questions, maintenance, evidence, galaxies, sharing, or opening the Dashboard, read `my-wiki-skill/SKILL.md` first and follow its relevant reference. Ordinary questions about concepts, people, products, methods, events, companies, or named projects belong here unless the user asks about repository code.
2. **Project development:** For implementation, architecture, tests, bugs, CLI, frontend, or deployment code, inspect this repository and preserve its patterns.
3. **Installation:** Enter setup only when the user asks to install/configure My Wiki or the Skill reports a missing project registration or vault. Do not repeat initialization during normal use.
4. **Publishing:** Commit or push code only when requested. Never publish vault knowledge, originals, exports, credentials, or local runtime state.

Do not use application source as a substitute for searching the vault. Do not duplicate operational workflows in this file; keep their single source of truth in `my-wiki-skill/`.

## Development Checks

- Run `npm test` after backend or workflow changes.
- Run `npm run dashboard:build` after frontend changes.
- Preserve cross-platform Node paths and Windows Dashboard launchers.
- Build Apple Container deployments from the repository root.
