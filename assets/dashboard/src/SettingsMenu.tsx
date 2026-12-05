import { useEffect, useRef, useState } from "react";
import { Bot, KeyRound, ListChecks, LoaderCircle, Save, Settings, ShieldCheck, Sparkles, Trash2, Wrench } from "lucide-react";
import { AgentInfo, AgentPreferences, DashboardSession, localApi, VikiApiProviderSettings, VikiApiSettings } from "./api";
import { AgentModelOptions, VikiExecutionOptions } from "./VikiExecutionOptions";
import { ThemeControl } from "./ThemeControl";
import { Dialog, GithubAccessDialog } from "./WorkspaceActions";
import "./settings.css";

type SettingsView = "api" | "access" | "repair" | "distill" | "viki" | "automation";
const automationTitle = (zh: boolean) => zh ? "自动维护" : "Automatic maintenance";
const agentSettingTitle = (kind: "repair" | "distill" | "viki", zh: boolean) => kind === "repair" ? (zh ? "修复 Agent 设置" : "Repair agent settings") : kind === "distill" ? (zh ? "蒸馏 Agent 设置" : "Distillation agent settings") : (zh ? "Viki 设置" : "Viki settings");

export function SettingsMenu({ language }: { language: "zh" | "en" }) {
  const zh = language === "zh";
  const menu = useRef<HTMLDetailsElement>(null);
  const [session, setSession] = useState<DashboardSession | null>(null);
  const [view, setView] = useState<SettingsView | null>(null);
  useEffect(() => {
    let cancelled = false;
    void localApi.session().then((value) => { if (!cancelled) setSession(value); }).catch(() => {});
    const close = (event: PointerEvent) => { if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false; };
    document.addEventListener("pointerdown", close);
    return () => { cancelled = true; document.removeEventListener("pointerdown", close); };
  }, []);
  const open = (next: SettingsView) => { if (menu.current) menu.current.open = false; setView(next); };
  const close = () => { setView(null); menu.current?.querySelector("summary")?.focus(); };
  return <>
    <details ref={menu} className="settings-control" onKeyDown={(event) => { if (event.key === "Escape" && menu.current) { menu.current.open = false; menu.current.querySelector("summary")?.focus(); } }}>
      <summary aria-label={zh ? "设置" : "Settings"} title={zh ? "设置" : "Settings"}><Settings size={17} /></summary>
      <div className="settings-menu" role="group" aria-label={zh ? "设置" : "Settings"}>
        <ThemeControl language={language} />
        <button type="button" className="settings-menu-command" onClick={() => open("automation")}><ListChecks size={16} /><span>{automationTitle(zh)}</span></button>
        {(["repair", "distill", "viki"] as const).map((kind) => {
          const Icon = kind === "repair" ? Wrench : kind === "distill" ? Sparkles : Bot;
          return <button key={kind} type="button" className="settings-menu-command" onClick={() => open(kind)}><Icon size={16} /><span>{agentSettingTitle(kind, zh)}</span></button>;
        })}
        {session?.canManageProviders ? <button type="button" className="settings-menu-command" onClick={() => open("api")}><KeyRound size={16} /><span>{zh ? "API 配置" : "API configuration"}</span></button> : null}
        {session?.canManageAccess ? <button type="button" className="settings-menu-command" onClick={() => open("access")}><ShieldCheck size={16} /><span>{zh ? "GitHub 访问白名单" : "GitHub access allowlist"}</span></button> : null}
      </div>
    </details>
    {view === "api" ? <ApiConfiguration language={language} onClose={close} /> : null}
    {view === "access" ? <GithubAccessDialog language={language} onClose={close} /> : null}
    {view === "automation" ? <AutomationConfiguration language={language} onClose={close} /> : null}
    {view === "repair" || view === "distill" || view === "viki" ? <AgentConfiguration kind={view} language={language} onClose={close} /> : null}
  </>;
}

function AutomationConfiguration({ language, onClose }: { language: "zh" | "en"; onClose: () => void }) {
  const zh = language === "zh";
  const [value, setValue] = useState<AgentPreferences["automation"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void localApi.agentPreferences().then((preferences) => {
      if (!cancelled) setValue(preferences.automation);
    }).catch((error) => { if (!cancelled) setError(error.message); });
    return () => { cancelled = true; };
  }, []);
  const save = async () => {
    if (!value || busy) return;
    setBusy(true); setError("");
    try {
      const preferences = await localApi.saveAgentPreferences({ automation: value });
      window.dispatchEvent(new CustomEvent("my-wiki:agent-preferences-updated", { detail: preferences }));
      onClose();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return <Dialog title={automationTitle(zh)} description="" onClose={() => { if (!busy) onClose(); }}>
    <form className="api-settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {value ? <fieldset className="agent-settings-fields" disabled={busy}>
        <label className="automation-toggle"><input type="checkbox" checked={value.enabled} onChange={(event) => setValue({ ...value, enabled: event.target.checked })} /><span>{zh ? "自动维护新文档" : "Automatically maintain new documents"}</span></label>
        <label><span>{zh ? "失败后重试次数" : "Retries after failure"}</span><select disabled={!value.enabled} value={value.retries} onChange={(event) => setValue({ ...value, retries: Number(event.target.value) })}>
          {[0, 1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}
        </select></label>
      </fieldset> : !error ? <span role="status">{zh ? "正在加载" : "Loading"}</span> : null}
      {error ? <p className="action-error" role="alert">{error}</p> : null}
      <div className="api-settings-actions"><button type="submit" className="primary-button" disabled={!value || busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}{zh ? "保存" : "Save"}</button></div>
    </form>
  </Dialog>;
}

function AgentConfiguration({ kind, language, onClose }: { kind: "repair" | "distill" | "viki"; language: "zh" | "en"; onClose: () => void }) {
  const zh = language === "zh";
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = info?.providers.find((item) => item.provider === provider);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([kind === "viki" ? localApi.vikiAgent() : localApi.agent(), localApi.agentPreferences()]).then(([agent, preferences]) => {
      if (cancelled) return;
      const saved = kind === "viki" ? { provider: preferences.viki.provider, model: "" } : preferences.queue[kind];
      setInfo(agent); setProvider(saved.provider || agent.defaultProvider || agent.providers[0]?.provider || ""); setModel(saved.model);
    }).catch((error) => { if (!cancelled) setError(error.message); });
    return () => { cancelled = true; };
  }, [kind]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", escape); return () => window.removeEventListener("keydown", escape);
  }, [busy, onClose]);
  const save = async () => {
    if (!selected || busy) return;
    setBusy(true); setError("");
    try {
      const preferences = await localApi.saveAgentPreferences(kind === "viki" ? { viki: { provider } } : { queue: { [kind]: { provider, model } } });
      window.dispatchEvent(new CustomEvent("my-wiki:agent-preferences-updated", { detail: preferences }));
      onClose();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return <Dialog title={agentSettingTitle(kind, zh)} description="" onClose={() => { if (!busy) onClose(); }}>
    <form className="api-settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {info ? <fieldset className="agent-settings-fields" disabled={busy}>
        {kind === "viki" ? <VikiExecutionOptions providers={info.providers} provider={provider} language={language}
          onProviderChange={setProvider} /> : <>
          <label><span>Agent CLI</span><select aria-label="Agent CLI" value={provider} onChange={(event) => { setProvider(event.target.value); setModel(""); }}>
            {!provider ? <option value="">{zh ? "没有可用 CLI" : "No available CLI"}</option> : null}
            {provider && !selected ? <option value={provider}>{provider} · {zh ? "已保存" : "Saved"}</option> : null}
            {info.providers.map((item) => <option key={item.provider} value={item.provider}>{item.label}</option>)}
          </select></label>
          <AgentModelOptions selected={selected} model={model} language={language} defaultModelLabel={`${zh ? "CLI 默认" : "CLI default"}${selected?.defaultModel ? ` · ${selected.defaultModel}` : ""}`} onModelChange={setModel} />
        </>}
      </fieldset> : !error ? <span role="status">{zh ? "正在加载" : "Loading"}</span> : null}
      {error ? <p className="action-error" role="alert">{error}</p> : null}
      <div className="api-settings-actions"><button type="submit" className="primary-button" disabled={!selected || busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}{zh ? "保存" : "Save"}</button></div>
    </form>
  </Dialog>;
}

function ApiConfiguration({ language, onClose }: { language: "zh" | "en"; onClose: () => void }) {
  const zh = language === "zh";
  const [data, setData] = useState<VikiApiSettings | null>(null);
  const [provider, setProvider] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const selected = data?.providers.find((item) => item.provider === provider) || data?.providers[0];
  useEffect(() => {
    let cancelled = false;
    void Promise.all([localApi.apiSettings(), localApi.agentPreferences().catch(() => null)]).then(([value, preferences]) => {
      if (cancelled) return;
      setData(value);
      setProvider(value.providers.find((item) => item.provider === preferences?.viki.provider)?.provider
        || value.providers.find((item) => item.configured)?.provider || value.providers[0]?.provider || "");
      window.setTimeout(() => input.current?.focus(), 0);
    }).catch((error) => { if (!cancelled) setError(String(error.message)); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", escape); return () => window.removeEventListener("keydown", escape);
  }, [busy, onClose]);
  const save = async (removeKey = false) => {
    if (!data || !selected || busy) return;
    if (removeKey && !window.confirm(zh ? `删除 ${selected.label} 密钥？后续对话将无法使用此 API。` : `Remove the ${selected.label} key? Future turns cannot use this API.`)) return;
    setBusy(true); setError(""); setSaved(false);
    try {
      const next = await localApi.saveApiSettings({ provider: selected.provider, model: selected.model,
        reasoningEffort: selected.reasoningEffort, region: selected.region,
        ...(removeKey ? { removeKey: true } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}) });
      setData(next);
      setApiKey(""); setSaved(true);
      const configured = next.providers.find((item) => item.provider === selected.provider)?.configured;
      if (!removeKey && configured) {
        const preferences = await localApi.saveAgentPreferences({ viki: { provider: selected.provider,
          models: { [selected.provider]: selected.model } } });
        window.dispatchEvent(new CustomEvent("my-wiki:agent-preferences-updated", { detail: preferences }));
      }
      window.dispatchEvent(new Event("my-wiki:providers-updated"));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const updateSelected = (patch: Partial<VikiApiProviderSettings>) => {
    if (!data || !selected) return;
    setData({ providers: data.providers.map((item) => item.provider === selected.provider ? { ...item, ...patch } : item) });
    setSaved(false);
  };
  return <Dialog title={zh ? "API 配置" : "API configuration"} description="" onClose={() => { if (!busy) onClose(); }}>
    <form className="api-settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {data ? <label><span>{zh ? "API 服务" : "API service"}</span><select value={selected?.provider || ""} disabled={busy} onChange={(event) => { setProvider(event.target.value); setApiKey(""); setError(""); setSaved(false); }}>{data.providers.map((item) => <option key={item.provider} value={item.provider}>{item.label}</option>)}</select></label> : null}
      <div className="api-settings-provider"><strong>{selected?.label || (zh ? "正在加载" : "Loading")}</strong><span>{selected ? (selected.configured ? (zh ? "已配置" : "Configured") : (zh ? "未配置" : "Not configured")) : ""}</span></div>
      {selected ? <>
        <label><span>API Key</span><input ref={input} type="password" autoComplete="new-password" spellCheck={false} disabled={busy || selected.keySource === "environment"} value={apiKey} onChange={(event) => { setApiKey(event.target.value); setSaved(false); }} placeholder={selected.keySource === "environment" ? (zh ? "由服务环境变量管理" : "Managed by service environment") : selected.configured ? (zh ? "已保存，留空保持不变" : "Saved; leave blank to keep") : (zh ? "输入 API 密钥" : "Enter API key")} /></label>
        {selected.regions.length > 1 ? <label><span>{zh ? "服务地域" : "Service region"}</span><select disabled={busy} value={selected.region} onChange={(event) => updateSelected({ region: event.target.value })}>{selected.regions.map((region) => <option key={region.id} value={region.id}>{region.label}</option>)}</select></label> : null}
        <label><span>{zh ? "默认模型" : "Default model"}</span><select aria-label={zh ? "默认模型" : "Default model"} disabled={busy} value={selected.model} onChange={(event) => updateSelected({ model: event.target.value })}>{selected.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label>
        <label><span>{zh ? "思考强度" : "Reasoning effort"}</span><select aria-label={zh ? "思考强度" : "Reasoning effort"} disabled={busy} value={selected.reasoningEffort} onChange={(event) => updateSelected({ reasoningEffort: event.target.value as VikiApiProviderSettings["reasoningEffort"] })}><option value="low">{zh ? "低" : "Low"}</option><option value="high">{zh ? "高" : "High"}</option><option value="max">{zh ? "最高" : "Max"}</option></select></label>
      </> : null}
      {error ? <p className="action-error" role="alert">{error}</p> : null}
      {saved ? <p role="status">{zh ? "已保存" : "Saved"}</p> : null}
      <div className="api-settings-actions">
        {selected?.keySource === "file" ? <button type="button" className="danger-button" disabled={busy} onClick={() => void save(true)}><Trash2 size={15} />{zh ? "删除密钥" : "Remove key"}</button> : null}
        <button type="submit" className="primary-button" disabled={!selected || busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}{zh ? "保存并启用" : "Save and use"}</button>
      </div>
    </form>
  </Dialog>;
}
