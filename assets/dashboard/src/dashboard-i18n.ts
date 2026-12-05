import React from "react";

export type Language = "en" | "zh";
type CopyVariables = Record<string, string | number>;

const copy = {
  en: {
    graphUnavailable: "Graph unavailable",
    loadingGraph: "Loading graph",
    localWorkspace: "My second brain",
    searchAndFilter: "Search My Wiki knowledge",
    search: "Search",
    searchPlaceholder: "Search concepts, tags, paths",
    clearSearch: "Clear search",
    universe: "Knowledge galaxy",
    knowledgeGraph: "Knowledge graph",
    documentCenter: "Library",
    universeCount: "{count} galaxies",
    back: "Back",
    evidenceTitle: "Evidence: {title}",
    neighbors: "Nearby concept planets",
    degree: "Degree",
    high: "High",
    graphAria: "My Wiki knowledge graph",
    resizePanel: "Resize information panel",
    language: "Language",
    switchChinese: "Switch to Chinese",
    switchEnglish: "Switch to English",
    selectNode: "Select a concept planet",
    evidence: "Evidence ({count})",
    backToKnowledge: "Back to Knowledge",
    status: "Status",
    type: "Type",
    links: "Links",
    backlinks: "Backlinks",
    noWikiText: "No concept content available",
    attention: "Attention",
    brokenPrefix: "Broken",
    gatePrefix: "Gate",
    evidenceLinks: "Evidence Links",
    connectedPages: "Connected Pages",
    noConnectedPages: "No connected pages",
    wikiEvidenceSummary: "{wiki} concept planets, {raw} references",
    visible: "Visible",
    wiki: "Concept planets",
    raw: "References",
    tags: "Tags",
    statuses: "Statuses",
    pending: "Awaiting maintenance",
    inbox: "Inbox",
    processed: "Maintained",
    broken: "Broken",
    centralWikiPages: "Central Concept Planets",
    linkStatus: "{count} links / {status}",
    vaultOverview: "Knowledge Graph Overview",
    graphHealth: "Graph health for visible knowledge galaxies",
    maintenanceQueue: "Maintenance Queue",
    queueSettings: "Queue agent settings",
    distillAgent: "Distillation",
    repairAgent: "Repair",
    agentCli: "Agent CLI",
    agentModel: "Model",
    cliDefault: "CLI default",
    savedSelection: "Saved selection",
    noPendingRaw: "No references awaiting maintenance",
    processBatch: "Maintain batch",
    maintainBatchConfirm: "Start batch maintenance for {distill} references awaiting distillation and {repair} references awaiting repair?",
    awaitingDistillation: "Awaiting distillation",
    deleteBatch: "Archive all",
    deletingBatch: "Archiving",
    deleteBatchConfirm: "Archive all {count} documents? Linked Concepts will be rebuilt from remaining evidence; unsupported Concepts will also be archived. Originals and history remain in Document history.",
    deleteBatchPartial: "Submitted {deleted} archives; {failed} could not be submitted.",
    processItem: "Maintain this item",
    resolveFollowupFirst: "Resolve the follow-up before maintenance",
    deleteQueueItem: "Archive this document",
    deleteQueueConfirm: "Archive \"{title}\"? Linked Concepts will be rebuilt from remaining evidence; unsupported Concepts will also be archived. Originals and history remain in Document history.",
    processingBatch: "Maintaining",
    maintenanceComplete: "Batch maintenance complete",
    maintenanceFailed: "Maintenance failed",
    agentUnavailable: "Local agent unavailable",
    lintRemaining: "{count} vault health issues remain",
    backToGraph: "Back to graph",
    readingMode: "Read",
    editingMode: "Edit",
    liveEditingMode: "Live editing",
    documentOutline: "Document outline",
    noDocumentOutline: "No headings in this document",
    editDocument: "Edit document",
    saveDocument: "Save document",
    cancelEditing: "Cancel editing",
    loadingDocument: "Loading document",
    renderingDocument: "Rendering document",
    renderMoreDocument: "Render more pages",
    retry: "Retry",
    savingDocument: "Saving",
    documentSaved: "Saved",
    unsavedChanges: "You have unsaved changes. Close this document?",
    editorPlaceholder: "Start writing Markdown...",
    uploadingImage: "Adding image",
    imageUploadFailed: "Could not add image",
    documentStats: "{words} words · {characters} characters · {lines} lines",
    unsavedDocument: "Unsaved",
    imageUnavailable: "Local image unavailable",
    repairItem: "Repair this reference",
    repairingItem: "Repairing reference",
    repairComplete: "Reference repair complete",
    repairStillBlocked: "Reference still needs follow-up",
    repairFailed: "Reference repair failed",
    queuedTask: "Queued",
    extractingTask: "Extracting",
    distillingTask: "Distilling",
    repairingTask: "Repairing"
  },
  zh: {
    graphUnavailable: "知识图谱不可用",
    loadingGraph: "正在加载知识图谱",
    localWorkspace: "我的第二大脑",
    searchAndFilter: "搜索 My Wiki 知识",
    search: "搜索",
    searchPlaceholder: "搜索概念、标签或路径",
    clearSearch: "清空搜索",
    universe: "知识星系",
    knowledgeGraph: "知识图谱",
    documentCenter: "文档中心",
    universeCount: "{count} 个星系",
    back: "返回",
    evidenceTitle: "证据：{title}",
    neighbors: "邻近概念星球",
    degree: "连接度",
    high: "高",
    graphAria: "My Wiki 知识图谱",
    resizePanel: "调整信息面板宽度",
    language: "语言",
    switchChinese: "切换为中文",
    switchEnglish: "切换为英文",
    selectNode: "请选择一个概念星球",
    evidence: "查看证据（{count}）",
    backToKnowledge: "返回知识层",
    status: "状态",
    type: "类型",
    links: "链接",
    backlinks: "反向链接",
    noWikiText: "暂无概念正文",
    attention: "需要注意",
    brokenPrefix: "断裂链接",
    gatePrefix: "维护门槛",
    evidenceLinks: "证据链接",
    connectedPages: "关联页面",
    noConnectedPages: "暂无关联页面",
    wikiEvidenceSummary: "{wiki} 个概念星球，{raw} 条参考资料",
    visible: "当前显示",
    wiki: "概念星球",
    raw: "参考资料",
    tags: "标签",
    statuses: "状态类型",
    pending: "待维护",
    inbox: "收件箱",
    processed: "已维护",
    broken: "断裂链接",
    centralWikiPages: "核心概念星球",
    linkStatus: "{count} 条链接 / {status}",
    vaultOverview: "知识图谱概览",
    graphHealth: "当前显示星系的图谱健康与维护状态",
    maintenanceQueue: "维护队列",
    queueSettings: "队列 Agent 设置",
    distillAgent: "蒸馏",
    repairAgent: "修复",
    agentCli: "Agent CLI",
    agentModel: "模型",
    cliDefault: "CLI 默认",
    savedSelection: "已保存设置",
    noPendingRaw: "没有待维护的参考资料",
    processBatch: "批量维护",
    maintainBatchConfirm: "将开始维护：待蒸馏 {distill} 条，待修复 {repair} 条。确认继续吗？",
    awaitingDistillation: "待蒸馏",
    deleteBatch: "批量归档",
    deletingBatch: "正在归档",
    deleteBatchConfirm: "归档全部 {count} 个文档？有关联 Concept 时先逆向蒸馏，失去全部支撑的 Concept 一并归档。原件和历史保存在历史文档中，可恢复。",
    deleteBatchPartial: "已提交 {deleted} 个归档，另有 {failed} 个提交失败。",
    processItem: "维护此条知识",
    resolveFollowupFirst: "请先解决待跟进问题，再进行维护",
    deleteQueueItem: "归档此文档",
    deleteQueueConfirm: "归档“{title}”？有关联 Concept 时先逆向蒸馏，失去全部支撑的 Concept 一并归档。原件和历史保存在历史文档中，可恢复。",
    processingBatch: "正在维护",
    maintenanceComplete: "本批维护完成",
    maintenanceFailed: "维护失败",
    agentUnavailable: "本地 Agent 不可用",
    lintRemaining: "仍有 {count} 个知识库健康问题",
    backToGraph: "返回图谱",
    readingMode: "阅读",
    editingMode: "编辑",
    liveEditingMode: "实时编辑",
    documentOutline: "文档大纲",
    noDocumentOutline: "本文档没有标题",
    editDocument: "编辑文档",
    saveDocument: "保存文档",
    cancelEditing: "取消编辑",
    loadingDocument: "正在加载文档",
    renderingDocument: "正在渲染文档",
    renderMoreDocument: "继续渲染后续页面",
    retry: "重试",
    savingDocument: "正在保存",
    documentSaved: "已保存",
    unsavedChanges: "文档还有未保存的修改，确定关闭吗？",
    editorPlaceholder: "开始编写 Markdown...",
    uploadingImage: "正在添加图片",
    imageUploadFailed: "图片添加失败",
    documentStats: "{words} 词 · {characters} 字符 · {lines} 行",
    unsavedDocument: "未保存",
    imageUnavailable: "本地图片不可用",
    repairItem: "修复这条参考资料",
    repairingItem: "正在修复参考资料",
    repairComplete: "参考资料修复完成",
    repairStillBlocked: "参考资料仍需跟进",
    repairFailed: "参考资料修复失败",
    queuedTask: "等待执行",
    extractingTask: "正在提取",
    distillingTask: "正在蒸馏",
    repairingTask: "正在修复"
  }
} as const;

type CopyKey = keyof typeof copy.en;
type Translator = (key: CopyKey, variables?: CopyVariables) => string;

export const I18nContext = React.createContext<{ language: Language; t: Translator }>({
  language: "en",
  t: (key) => copy.en[key]
});

export function detectInitialLanguage(): Language {
  try {
    const saved = window.localStorage.getItem("my-wiki-language");
    if (saved === "en" || saved === "zh") return saved;
  } catch {
    // Browser storage can be unavailable in hardened local profiles.
  }
  const systemLanguage = window.navigator.languages?.[0] ?? window.navigator.language ?? "en";
  return systemLanguage.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function translatorFor(language: Language): Translator {
  return (key, variables = {}) => Object.entries(variables).reduce(
    (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
    copy[language][key] as string
  );
}

export function useI18n() {
  return React.useContext(I18nContext);
}

export function localizedStatus(value: string, language: Language) {
  if (language === "en") return value;
  const statuses: Record<string, string> = {
    active: "有效",
    inbox: "待维护",
    processed: "已维护",
    "needs-followup": "待跟进",
    stale: "已过期",
    unknown: "未知"
  };
  return statuses[value.toLowerCase()] ?? value;
}

export function localizedFollowupReason(value: string, language: Language) {
  if (value.startsWith("transcription-format:failed:")) return language === "zh" ? `转写整理失败，原文已保留：${value.slice("transcription-format:failed:".length)}` : `Transcript formatting failed; original retained: ${value.slice("transcription-format:failed:".length)}`;
  if (value.startsWith("transcription-format:ambiguous:")) return language === "zh" ? `转写断句需要核对：${value.slice("transcription-format:ambiguous:".length)}` : `Transcript punctuation needs review: ${value.slice("transcription-format:ambiguous:".length)}`;
  const reason = value.trim().toLowerCase();
  if (reason.startsWith("missing-visual-evidence:")) {
    const detail = value.slice(value.indexOf(":") + 1).replace(/^pages=/i, language === "zh" ? "页码 " : "pages ");
    return language === "zh" ? `PDF 页面图片或图形证据缺失（${detail}）` : `PDF visual evidence is missing (${detail})`;
  }
  if (reason.startsWith("formula-syntax-error:")) {
    const detail = value.slice(value.indexOf(":") + 1).replace(/^pages=/i, language === "zh" ? "页码 " : "pages ");
    return language === "zh" ? `公式语法无法渲染（${detail}）` : `Formula syntax cannot render (${detail})`;
  }
  if (reason.startsWith("formula-strict-warning:")) {
    const detail = value.slice(value.indexOf(":") + 1).replace(/^pages=/i, language === "zh" ? "页码 " : "pages ");
    return language === "zh" ? `公式结构可疑（${detail}）` : `Formula structure needs repair (${detail})`;
  }
  const messages: Record<string, { en: string; zh: string }> = {
    "extraction:low-quality": { en: "PDF OCR quality is too low", zh: "PDF OCR 质量不足" },
    "metadata:title-unresolved": { en: "Missing title; repair will infer one from the content", zh: "未识别到有效标题，修复时将根据正文补题" },
    "transcription-format:pending": { en: "Audio transcribed; punctuation and paragraph formatting pending", zh: "语音已转写，等待补标点与语义分段" },
    "extraction:failed": { en: "File extraction failed", zh: "文件提取失败" },
    "extraction:partial": { en: "File extraction is incomplete", zh: "文件提取不完整" },
    "extraction:empty": { en: "No readable content was extracted", zh: "未提取到可读正文" },
    "extraction:skipped-large": { en: "File exceeds the automatic extraction limit", zh: "文件超出自动提取范围" },
    "capture:needs-followup": { en: "The captured source needs review", zh: "来源内容需要人工检查" }
  };
  const message = messages[reason];
  if (message) return message[language];
  return language === "zh" ? `需要跟进：${value}` : `Follow-up required: ${value}`;
}

export function localizedVisualGap(pages: number[], language: Language) {
  const detail = pages.join(", ");
  return language === "zh"
    ? `疑似缺失 PDF 页面图片或图形证据（页码 ${detail}）`
    : `PDF page images or visual evidence may be missing (pages ${detail})`;
}
