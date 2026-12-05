# My Wiki

[English](README.en.md)

**My Wiki 是一个由 AI Agent 维护的本地优先知识库。** 它把网页、PDF、图片和办公文档整理成可复用的 Markdown 概念，让重要结论能追溯到原文。

![My Wiki 的知识图谱与概览](.github/assets/knowledge-universe.png)

## 快速开始

安装 Git 和 Node.js 22.12 或更高版本（含 npm），然后运行：

```bash
git clone https://github.com/NimaChu/my-wiki.git
cd my-wiki
npm ci
npm run setup
npm run wiki -- init "/path/to/my-vault" --name personal --use
npm run dashboard:open
```

把 `/path/to/my-vault` 换成仓库外的本地目录。Dashboard 默认只监听本机。

也可以直接用 Codex、Claude Code 或 OpenCode 打开这个仓库。Agent 会按 [项目指引](AGENTS.md) 操作同一套知识库，不必另装 Skill。可以直接说：「把这篇文章入库」「维护知识库」「按库里的资料回答，并附上证据」。

**在其他工作区使用：** 执行 `npm run skill:install`，或通过 `npx my-wiki-skill@latest` 安装发布版 [Skill](my-wiki-skill/SKILL.md)。它是连接适配器，不包含应用或知识库。也可以让 Agent「连接远程知识库」，通过服务端 GitHub 白名单授权，无需在客户端安装应用。见 [远程使用](my-wiki-skill/references/remote.md)。

## 工作方式

1. **保存证据。** 保留原件和图片，将提取的正文写成 Markdown Reference。质量检查未通过的资料留在维护队列，不直接蒸馏。
2. **蒸馏知识。** Agent 从一篇或多篇 Reference 提炼或更新可独立复用的 Concept，链接回支撑它的资料，而不是给每份文档只写一篇摘要。
3. **检索与复用。** 在知识图谱中浏览概念，或用 Viki 在所选星系内问答、查看引用，按需联网补充。Viki 可使用本地 CLI 或配置的模型 API；网页修复和蒸馏使用本地 Agent CLI。

在**文档中心**录入、预览和整理原件，更新版本、归档文档或从历史恢复；在**快速笔记**中写草稿，保存后再决定是否入库。网页可自动推进提取、必要的修复和蒸馏，也可在维护队列里手动处理。

## 数据与分享

知识库独立于应用仓库：`concepts/` 存概念，`references/sources/` 存 Markdown 证据，`references/assets/` 和 `references/originals/` 存附件与原件。无需云数据库、向量库或 Obsidian；同一套文件可以用 Markdown 编辑器打开，或交给 RAG 检索。

概念采用 [OKF v0.2](https://github.com/GoogleCloudPlatform/open-knowledge-format) 兼容的 Markdown。用 `.mywiki` 分享整个知识星系及其关联证据，导入前可预览冲突；用 `npm run wiki -- export-okf` 导出独立的 OKF 目录。

## 参考

- [Agent 工作流](my-wiki-skill/references/workflows.md) · [CLI 命令](my-wiki-skill/references/commands.md) · [知识库结构](my-wiki-skill/references/knowledge-model.md)
- [文档提取与验收](docs/document-extraction.md) · [小红书视频转写](docs/video-transcription.md) · [Viki 配置](docs/viki-transports.md)
- [Dashboard 与公网部署](assets/dashboard/README.md#github-only-public-access) · [容器部署](deploy/apple-container/README.md)

源码采用 [MIT 许可证](LICENSE.txt)，内置宠物资源见 [许可说明](assets/dashboard/pets/NOTICE.md)。
