# My Wiki

[简体中文](README.md)

**My Wiki is a local-first knowledge base maintained by AI agents.** It turns webpages, PDFs, images, and office documents into reusable Markdown concepts with claims you can trace to the original source.

![My Wiki knowledge graph and overview](.github/assets/knowledge-universe.png)

## Quick Start

Install Git and Node.js 22.12 or later (with npm), then run:

```bash
git clone https://github.com/NimaChu/my-wiki.git
cd my-wiki
npm ci
npm run setup
npm run wiki -- init "/path/to/my-vault" --name personal --use
npm run dashboard:open
```

Replace `/path/to/my-vault` with a local directory outside the repository. The Dashboard listens on loopback by default.

You can also open this repository in Codex, Claude Code, or OpenCode. The agent follows the [project instructions](AGENTS.md) and works with the same vault, no Skill installation required. Try “Capture this article,” “Maintain the vault,” or “Answer from my sources and show the evidence.”

**From another workspace:** Run `npm run skill:install`, or install the published [Skill](my-wiki-skill/SKILL.md) with `npx my-wiki-skill@latest`. It is a bridge, not the application or a vault. You can also ask your agent to “connect to the remote knowledge base” and authorize with a server-allowlisted GitHub account, without installing the application on the client. See [remote access](my-wiki-skill/references/remote.md).

## How It Works

1. **Preserve evidence.** Keep originals and images alongside Markdown References. Sources that fail extraction checks stay in the queue for review rather than going straight to distillation.
2. **Distill knowledge.** The agent creates or updates reusable Concepts from one or more References and links them back to supporting evidence, instead of writing one summary per document.
3. **Find and reuse it.** Explore Concepts in the graph, or ask Viki within selected galaxies, follow citations, and optionally search the web. Viki can use a local CLI or a configured model API; browser-based repair and distillation use a local agent CLI.

Use the **Document Center** to add, preview, organize, version, archive, and restore documents. Use **Quick Notes** to draft locally and decide later what to add to the vault. The web app can automatically extract, repair when needed, and distill new sources, or you can manage those steps in the maintenance queue.

## Storage And Sharing

The vault lives outside the application repository: `concepts/` holds Concepts, `references/sources/` holds Markdown evidence, and `references/assets/` and `references/originals/` hold attachments and originals. No cloud database, vector database, or Obsidian installation is required. Use the same files in a Markdown editor or as input to RAG.

Concepts use Markdown compatible with [OKF v0.2](https://github.com/GoogleCloudPlatform/open-knowledge-format). Share a galaxy and its linked evidence as a `.mywiki` package, with conflict previews on import. Run `npm run wiki -- export-okf` to export a standalone OKF directory.

## References

- [Agent workflows](my-wiki-skill/references/workflows.md) · [CLI commands](my-wiki-skill/references/commands.md) · [Vault structure](my-wiki-skill/references/knowledge-model.md)
- [Document extraction and checks](docs/document-extraction.md) · [Xiaohongshu video transcription](docs/video-transcription.md) · [Viki configuration](docs/viki-transports.md)
- [Dashboard and public access](assets/dashboard/README.md#github-only-public-access) · [Container deployment](deploy/apple-container/README.md)

Source code is [MIT-licensed](LICENSE.txt). Bundled pet artwork has [separate attribution and terms](assets/dashboard/pets/NOTICE.md).
