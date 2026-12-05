import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Archive, LoaderCircle, RotateCcw, Sparkles, Wrench, X } from "lucide-react";
import { AgentInfo, AgentPreferences, AgentTaskSelection, InboxItem, Job, localApi, MaintenanceResult, RepairResult, TaskProgress, waitForJob } from "./api";
import { maintenanceStageLabel } from "./maintenance-status";
import { progressPhaseLabel } from "./progress-phases";
import { Language, translatorFor, localizedStatus, localizedFollowupReason, localizedVisualGap } from "./dashboard-i18n";

type QueueNode = { id: string; path: string; title: string; status: string; tags: string[]; out: string[]; backlinks: string[]; followupReasons?: string[]; visualGapPages?: number[] };
type QueueGraph = { queues: { inbox: string[]; needsFollowup: string[]; stale: string[] } };
const emptyNodes = new Map<string, QueueNode>();

export function QueueSummary({ language, graph, nodeById = emptyNodes, onSelect, onClose }: { language: Language; graph?: QueueGraph; nodeById?: Map<string, QueueNode>; onSelect: (id: string) => void; onClose?: () => void }) {
  const t = translatorFor(language);
  const [queueItems, setQueueItems] = useState<InboxItem[]>([]);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [queueError, setQueueError] = useState("");
  const queueVersions = useRef(new Map<string, string>());
  const captureItems = queueItems.filter((item) => item.stage === "upload" || (item.stage === "extract" && item.jobStatus !== "failed") || !item.path);
  const queueByPath = new Map(queueItems.filter((item) => item.path).map((item) => [item.path, item]));
  const queueSignature = queueItems.map((item) => `${item.path}:${item.documentVersion}:${item.stage}:${item.jobStatus}`).join("|");
  useEffect(() => { window.dispatchEvent(new Event("my-wiki:graph-updated")); }, [queueSignature]);
  const extractingIds = new Set(captureItems.map((item) => item.path.replace(/\.md$/i, "")));
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set());
  const ids = [...new Set([...(graph?.queues.inbox || []), ...(graph?.queues.needsFollowup || []), ...(graph?.queues.stale || [])])]
    .filter((id) => id.startsWith("references/sources/") && !deletedIds.has(id) && !extractingIds.has(id));
  const nodes: QueueNode[] = queueLoaded
    ? queueItems.filter(item => item.path && !captureItems.includes(item)).map(item => {
        const id = item.path.replace(/\.md$/i, "");
        const known = nodeById.get(id);
        return { ...known, id, path: item.path, title: item.title, type: "Reference", status: item.referenceStatus || item.status,
          tags: known?.tags || [], out: known?.out || [], backlinks: known?.backlinks || [],
          followupReasons: item.followupReasons || [], visualGapPages: item.visualGapPages || [] };
      }).filter(node => !deletedIds.has(node.id))
    : ids.map((id) => nodeById.get(id)).filter(Boolean) as QueueNode[];
  const batchNodes = nodes.slice(0, 500);
  const [agentState, setAgentState] = useState<AgentInfo | null>(null);
  const [activeJobs, setActiveJobs] = useState<Map<string, Job>>(() => new Map());
  const [pendingPaths, setPendingPaths] = useState<Set<string>>(() => new Set());
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [result, setResult] = useState<MaintenanceResult | null>(null);
  const [repairResult, setRepairResult] = useState<RepairResult | null>(null);
  const [error, setError] = useState("");
  const [errorAction, setErrorAction] = useState<"maintenance" | "repair">("maintenance");
  const [queueAgentSettings, setQueueAgentSettings] = useState<QueueAgentSettings>(() => loadQueueAgentSettings());

  useEffect(() => {
    let revision = 0;
    let cancelled = false;
    const refresh = async () => {
      const request = ++revision;
      void localApi.inbox().then(({ items }) => {
        if (cancelled || request !== revision) return;
        if (items.some(item => item.path && queueVersions.current.has(item.path) && queueVersions.current.get(item.path) !== (item.documentVersion || ""))) {
          setResult(null); setRepairResult(null); setError("");
        }
        queueVersions.current = new Map(items.filter(item => item.path).map(item => [item.path, item.documentVersion || ""]));
        setDeletedIds((current) => {
          const returned = new Set(items.filter(item => item.path).map(item => item.path.replace(/\.md$/i, "")));
          return [...current].some(id => returned.has(id)) ? new Set([...current].filter(id => !returned.has(id))) : current;
        });
        setQueueItems(items);
        setQueueLoaded(true);
        setQueueError("");
      }).catch((reason) => { if (!cancelled && request === revision) setQueueError(reason instanceof Error ? reason.message : String(reason)); });
      const [agent, preferences] = await Promise.all([
        localApi.agent(),
        localApi.agentPreferences().catch(() => null)
      ]);
      if (cancelled || request !== revision) return;
      setAgentState(agent);
      setActiveJobs(new Map((agent.activeRawJobs || []).flatMap((job) => rawJobPath(job) ? [[rawJobPath(job), job] as const] : [])));
      setQueueAgentSettings((current) => mergeQueueAgentSettings(current, preferences?.queue));
    };
    void refresh().catch(() => setAgentState(null));
    const timer = window.setInterval(() => void refresh().catch(() => {}), 1500);
    const update = () => { void refresh().catch(() => {}); };
    window.addEventListener("my-wiki:agent-preferences-updated", update);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("my-wiki:agent-preferences-updated", update); };
  }, []);

  useEffect(() => {
    if (!agentState?.available) return;
    setQueueAgentSettings((current) => initializeQueueAgentSettings(agentState, current));
  }, [agentState]);

  useEffect(() => {
    persistQueueAgentSettings(queueAgentSettings);
  }, [queueAgentSettings]);

  const processNodes = async (selectedNodes: QueueNode[], confirmBatch = false) => {
    if (selectedNodes.length === 0 || !agentState?.available) return;
    if (confirmBatch) {
      const repair = selectedNodes.filter((node) => node.status === "needs-followup").length;
      const distill = selectedNodes.length - repair;
      if (!window.confirm(t("maintainBatchConfirm", { distill, repair }))) return;
    }
    setError("");
    setErrorAction("maintenance");
    setResult(null);
    setRepairResult(null);
    const selectedPaths = selectedNodes.map((node) => node.path);
    setPendingPaths((current) => new Set([...current, ...selectedPaths]));
    try {
      const preferences = await localApi.agentPreferences();
      const normalizedSettings = effectiveQueueAgentSettings(agentState, mergeQueueAgentSettings(queueAgentSettings, preferences.queue));
      const distillSelection = normalizedSettings.distill;
      const outcome = selectedNodes.length === 1 && selectedNodes[0].status !== "needs-followup"
        ? { jobs: [await localApi.maintain([selectedNodes[0].path], 1, distillSelection)] }
        : await localApi.maintainBatch(selectedNodes.map((node) => node.path), selectedNodes.length, normalizedSettings);
      setActiveJobs((current) => new Map([
        ...current,
        ...outcome.jobs.flatMap((job) => rawJobPath(job) ? [[rawJobPath(job), job] as const] : [])
      ]));
      setPendingPaths((current) => new Set([...current].filter((item) => !selectedPaths.includes(item))));
      const settled = await Promise.allSettled(outcome.jobs.map(async (job) => {
        try {
          return await waitForJob(job);
        } finally {
          window.dispatchEvent(new Event("my-wiki:graph-updated"));
          window.dispatchEvent(new Event("my-wiki:drive-updated"));
          const agent = await localApi.agent().catch(() => null);
          if (agent) setAgentState(agent);
        }
      }));
      const completed = settled.flatMap((item) => item.status === "fulfilled" ? [item.value] : []);
      const latestMaintenance = [...completed].reverse().find((job) => job.type === "agent-maintenance");
      if (latestMaintenance?.result) setResult(latestMaintenance.result as MaintenanceResult);
      const failed = settled.filter((item) => item.status === "rejected");
      if (failed.length) setError(failed.map((item) => item.status === "rejected" ? item.reason?.message || String(item.reason) : "").join("；"));
      setAgentState(await localApi.agent());
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      localApi.agent().then(setAgentState).catch(() => {});
    } finally {
      setPendingPaths((current) => new Set([...current].filter((item) => !selectedPaths.includes(item))));
    }
  };

  const repairNode = async (node: QueueNode) => {
    if (node.status !== "needs-followup" || activeJobs.has(node.path) || pendingPaths.has(node.path) || !agentState?.available) return;
    setError("");
    setErrorAction("repair");
    setResult(null);
    setRepairResult(null);
    setPendingPaths((current) => new Set(current).add(node.path));
    try {
      const preferences = await localApi.agentPreferences();
      const normalizedSettings = effectiveQueueAgentSettings(agentState, mergeQueueAgentSettings(queueAgentSettings, preferences.queue));
      const initial = await localApi.repair(node.path, normalizedSettings.repair);
      setActiveJobs((current) => new Map(current).set(node.path, initial));
      setPendingPaths((current) => { const next = new Set(current); next.delete(node.path); return next; });
      const complete = await waitForJob(initial);
      setRepairResult(complete.result as RepairResult);
      setAgentState(await localApi.agent());
      window.dispatchEvent(new Event("my-wiki:graph-updated"));
      window.dispatchEvent(new Event("my-wiki:drive-updated"));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      localApi.agent().then(setAgentState).catch(() => {});
    } finally {
      setPendingPaths((current) => { const next = new Set(current); next.delete(node.path); return next; });
    }
  };

  const deleteNode = async (node: QueueNode) => {
    if (activeJobs.has(node.path) || pendingPaths.has(node.path) || deletingPath || deletingBatch) return;
    if (!window.confirm(t("deleteQueueConfirm", { title: node.title }))) return;
    setDeletingPath(node.path);
    setError("");
    setResult(null);
    setRepairResult(null);
    try {
      const result = await localApi.archiveDocument(node.path, true);
      if ("type" in result) trackArchive(result);
      setDeletedIds((current) => new Set(current).add(node.id));
      window.dispatchEvent(new Event("my-wiki:graph-updated"));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setDeletingPath(null);
    }
  };

  const deleteAllNodes = async () => {
    if (nodes.length === 0 || deletingPath || deletingBatch) return;
    if (!window.confirm(t("deleteBatchConfirm", { count: nodes.length }))) return;
    setDeletingBatch(true);
    setError("");
    setResult(null);
    setRepairResult(null);
    try {
      const deletedPaths = new Set<string>();
      const archivedOriginals = new Set<string>();
      const failed: string[] = [];
      for (const node of nodes) {
        const original = queueByPath.get(node.path)?.snapshotPath || "";
        if (original && archivedOriginals.has(original)) { deletedPaths.add(node.path); continue; }
        try {
          const result = await localApi.archiveDocument(node.path, true);
          if ("type" in result) trackArchive(result);
          deletedPaths.add(node.path);
          if (original) archivedOriginals.add(original);
        } catch (error) { failed.push(`${node.title}: ${error instanceof Error ? error.message : String(error)}`); }
      }
      setDeletedIds((current) => {
        const next = new Set(current);
        for (const node of nodes) if (deletedPaths.has(node.path)) next.add(node.id);
        return next;
      });
      if (failed.length > 0) setError(t("deleteBatchPartial", { deleted: deletedPaths.size, failed: failed.length }) + " " + failed.join("; "));
      window.dispatchEvent(new Event("my-wiki:graph-updated"));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setDeletingBatch(false);
    }
  };

  const trackArchive = (job: Job) => {
    void waitForJob(job).catch((reason) => setError(reason.message)).finally(() => {
      window.dispatchEvent(new Event("my-wiki:graph-updated"));
      window.dispatchEvent(new Event("my-wiki:drive-updated"));
    });
  };
  const retryArchive = async (item: InboxItem) => {
    if (deletingPath) return;
    setDeletingPath(item.snapshotPath); setError("");
    try { const result = await localApi.archiveDocument(item.snapshotPath); if ("type" in result) trackArchive(result); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setDeletingPath(null); }
  };

  return (
    <section className="queue-panel">
      <div className="queue-heading">
        <h2>{t("maintenanceQueue")} <span className="queue-count">{nodes.length + captureItems.length}</span></h2>
        <div className="queue-heading-actions">
          <button
            type="button"
            className="maintenance-button"
            disabled={batchNodes.length === 0 || Boolean(deletingPath) || deletingBatch || !agentState?.available}
            title={agentState?.available === false ? t("agentUnavailable") : t("processBatch")}
            onClick={() => void processNodes(batchNodes, true)}
          >
            <Sparkles size={14} />
            {t("processBatch")}
          </button>
          <button
            type="button"
            className="batch-delete-button"
            disabled={nodes.length === 0 || Boolean(deletingPath) || deletingBatch}
            title={t("deleteBatch")}
            onClick={() => void deleteAllNodes()}
          >
            {deletingBatch ? <LoaderCircle className="spin" size={14} /> : <Archive size={14} />}
            {deletingBatch ? t("deletingBatch") : t("deleteBatch")}
          </button>
        </div>
        {onClose ? <button className="queue-return" type="button" aria-label={language === "zh" ? "返回聊天" : "Back to chat"} title={language === "zh" ? "返回聊天" : "Back to chat"} onClick={onClose}><X size={20} /></button> : null}
      </div>
      {queueError ? <p className="maintenance-error" role="alert">{queueError}</p> : null}
      {!queueLoaded && !graph && !queueError ? <p role="status" className="muted">{language === "zh" ? "正在读取维护队列…" : "Loading maintenance queue…"}</p> : null}
      {(queueLoaded || graph) && nodes.length === 0 && captureItems.length === 0 ? (
        <p className="muted">{t("noPendingRaw")}</p>
      ) : (
        <div className="queue-list">
          {captureItems.map((item) => (
            <div className="queue-item queue-item-extracting" key={`capture:${item.jobId}`}>
              <div className="queue-item-main">
                <strong>{item.title}</strong>
                <span>{maintenanceStageLabel(item, language)}</span>
                {item.jobStatus === "failed" ? <small>{item.preview}</small> : null}
                {item.progress ? <QueueProgress progress={item.progress} language={language} /> : null}
              </div>
              <div className="queue-item-actions">{item.jobStatus === "failed" ? item.stage === "unlearn" ? <button type="button" className="queue-item-process" disabled={Boolean(deletingPath)} title={language === "zh" ? "重试逆向蒸馏与归档" : "Retry reverse distillation and archival"} aria-label={language === "zh" ? "重试归档" : "Retry archive"} onClick={() => void retryArchive(item)}><RotateCcw size={14} /></button> : <AlertTriangle size={14} /> : <LoaderCircle className="spin" size={14} />}</div>
            </div>
          ))}
          {nodes.map((node) => (
            <div className="queue-item" key={node.id}>
              <button className="queue-item-main" type="button" onClick={() => onSelect(node.id)}>
                <strong>{node.title}</strong>
                <span>{pendingPaths.has(node.path) ? t("queuedTask") : rawTaskLabel(activeJobs.get(node.path), language) || (queueByPath.has(node.path) ? maintenanceStageLabel(queueByPath.get(node.path)!, language) : node.status === "needs-followup" ? localizedStatus(node.status, language) : t("awaitingDistillation"))}</span>
                {queueByPath.get(node.path)?.jobStatus === "failed" ? <small>{queueByPath.get(node.path)?.preview}</small> : null}
                {queueByPath.get(node.path)?.progress ? <QueueProgress progress={queueByPath.get(node.path)!.progress!} language={language} /> : null}
                {node.status === "needs-followup" && node.visualGapPages?.length ? (
                  <small className="queue-item-followup">{localizedVisualGap(node.visualGapPages, language)}</small>
                ) : node.status === "needs-followup" && node.followupReasons?.length ? (
                  <small className="queue-item-followup">{localizedFollowupReason(node.followupReasons[0], language)}</small>
                ) : null}
              </button>
              <div className="queue-item-actions">
                {(() => {
                  const repairing = node.status === "needs-followup";
                  const actionLabel = repairing ? t("repairItem") : t("processItem");
                  return (
                <button
                  className={`queue-item-process${repairing ? " queue-item-repair" : ""}`}
                  type="button"
                  aria-label={actionLabel}
                  title={agentState?.available === false ? t("agentUnavailable") : actionLabel}
                  disabled={pendingPaths.has(node.path) || activeJobs.has(node.path) || Boolean(deletingPath) || deletingBatch || !agentState?.available}
                  onClick={() => void (repairing ? repairNode(node) : processNodes([node]))}
                >
                  {pendingPaths.has(node.path) || activeJobs.has(node.path) ? <LoaderCircle className="spin" size={14} /> : repairing ? <Wrench size={14} /> : <Sparkles size={14} />}
                </button>
                  );
                })()}
                <button
                  className="queue-item-delete"
                  type="button"
                  aria-label={t("deleteQueueItem")}
                  title={t("deleteQueueItem")}
                  disabled={pendingPaths.has(node.path) || activeJobs.has(node.path) || Boolean(deletingPath) || deletingBatch}
                  onClick={() => void deleteNode(node)}
                >
                  {deletingPath === node.path ? <LoaderCircle className="spin" size={14} /> : <Archive size={14} />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {result ? <div className="maintenance-result"><strong>{t("maintenanceComplete")}</strong><p>{result.summary}</p>{result.lintIssues > 0 ? <span>{t("lintRemaining", { count: result.lintIssues })}</span> : null}</div> : null}
      {repairResult ? (
        <div className={repairResult.unlocked ? "maintenance-result" : "maintenance-error"}>
          <strong>{t(repairResult.unlocked ? "repairComplete" : "repairStillBlocked")}</strong>
          <p>{repairResult.summary}</p>
          {repairResult.remainingReasons.length > 0 ? <span>{repairResult.remainingReasons.map((reason) => localizedFollowupReason(reason, language)).join("；")}</span> : null}
        </div>
      ) : null}
      {error ? <div className="maintenance-error"><strong>{t(errorAction === "repair" ? "repairFailed" : "maintenanceFailed")}</strong><p>{error}</p></div> : null}
    </section>
  );
}

type QueueAgentSettings = {
  distill: AgentTaskSelection;
  repair: AgentTaskSelection;
};

function loadQueueAgentSettings(remote?: AgentPreferences["queue"]): QueueAgentSettings {
  try {
    const local = {
      distill: {
        provider: String(window.localStorage.getItem("my-wiki-queue-distill-provider") || "").trim().toLowerCase(),
        model: String(window.localStorage.getItem("my-wiki-queue-distill-model") || "").trim()
      },
      repair: {
        provider: String(window.localStorage.getItem("my-wiki-queue-repair-provider") || "").trim().toLowerCase(),
        model: String(window.localStorage.getItem("my-wiki-queue-repair-model") || "").trim()
      }
    };
    return {
      distill: {
        provider: local.distill.provider || remote?.distill.provider || "",
        model: local.distill.model || remote?.distill.model || ""
      },
      repair: {
        provider: local.repair.provider || remote?.repair.provider || "",
        model: local.repair.model || remote?.repair.model || ""
      }
    };
  } catch {
    return { distill: { provider: "", model: "" }, repair: { provider: "", model: "" } };
  }
}

function mergeQueueAgentSettings(local: QueueAgentSettings, remote?: AgentPreferences["queue"]): QueueAgentSettings {
  return {
    distill: remote?.distill.provider ? remote.distill : local.distill,
    repair: remote?.repair.provider ? remote.repair : local.repair
  };
}

function initializeQueueAgentSettings(agent: AgentInfo, settings: QueueAgentSettings): QueueAgentSettings {
  const fallback = agent.providers.find((item) => item.provider === agent.defaultProvider) || agent.providers[0];
  const initialize = (selection: AgentTaskSelection): AgentTaskSelection => {
    if (selection.provider) return selection;
    return { provider: fallback?.provider || agent.provider, model: selection.model };
  };
  const next = { distill: initialize(settings.distill), repair: initialize(settings.repair) };
  return next.distill.provider === settings.distill.provider
    && next.distill.model === settings.distill.model
    && next.repair.provider === settings.repair.provider
    && next.repair.model === settings.repair.model
    ? settings
    : next;
}

function effectiveQueueAgentSettings(agent: AgentInfo, settings: QueueAgentSettings): QueueAgentSettings {
  const fallback = agent.providers.find((item) => item.provider === agent.defaultProvider) || agent.providers[0];
  const resolve = (selection: AgentTaskSelection): AgentTaskSelection => {
    const selected = agent.providers.find((item) => item.provider === selection.provider);
    return selected
      ? selection
      : { provider: fallback?.provider || agent.provider, model: "" };
  };
  return { distill: resolve(settings.distill), repair: resolve(settings.repair) };
}

function persistQueueAgentSettings(settings: QueueAgentSettings) {
  try {
    window.localStorage.setItem("my-wiki-queue-distill-provider", settings.distill.provider);
    window.localStorage.setItem("my-wiki-queue-distill-model", settings.distill.model);
    window.localStorage.setItem("my-wiki-queue-repair-provider", settings.repair.provider);
    window.localStorage.setItem("my-wiki-queue-repair-model", settings.repair.model);
  } catch {
    // Queue settings remain available for this browser session.
  }
}

function rawJobPath(job: Job) {
  return String(job.meta.path || (Array.isArray(job.meta.paths) ? job.meta.paths[0] : "") || "");
}

function rawTaskLabel(job: Job | undefined, language: "en" | "zh") {
  if (!job) return "";
  if (job.status === "queued") return language === "zh" ? "等待执行" : "Queued";
  if (job.meta.action === "repair") return language === "zh" ? "正在修复" : "Repairing";
  return language === "zh" ? "正在蒸馏" : "Distilling";
}

function QueueProgress({ progress, language }: { progress: TaskProgress; language: "en" | "zh" }) {
  const percent = progress.percent;
  const label = progressPhaseLabel(progress.phase, language, { message: progress.message, fallbackZh: "处理中", fallbackEn: "Working" });
  const detail = progress.total > 0 && progress.current > 0 ? `${label} · ${progress.current}/${progress.total}` : label;
  return (
    <div className="task-progress" role="progressbar" aria-label={detail} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
      <div className="task-progress-label"><span>{detail}</span>{percent !== null ? <strong>{percent}%</strong> : null}</div>
      <div className={`task-progress-track${percent === null ? " is-indeterminate" : ""}`}><span style={percent === null ? undefined : { width: `${percent}%` }} /></div>
    </div>
  );
}
