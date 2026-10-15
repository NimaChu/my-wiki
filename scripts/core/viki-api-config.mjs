import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const pendingWrites = new Map();

export const DEEPSEEK_MODELS = [
  { id: "deepseek-flash", label: "DeepSeek V4.1 Flash" },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" }
];

export const TENCENT_TOKEN_PLAN_MODELS = [
  { id: "auto", label: "Auto" },
  { id: "glm-5.3-flash", label: "GLM-5.3-Flash" },
  { id: "glm-5.3", label: "GLM-5.3" },
  { id: "glm-5.2", label: "GLM-5.2" },
  { id: "glm-5", label: "GLM-5" },
  { id: "glm-5.1", label: "GLM-5.1" },
  { id: "glm-5-turbo", label: "GLM-5-Turbo" },
  { id: "kimi-k3", label: "Kimi K3" },
  { id: "kimi-k2.7-code", label: "Kimi K2.7 Code" },
  { id: "kimi-k2.7-code-highspeed", label: "Kimi K2.7 Code HighSpeed" },
  { id: "kimi-k2.6", label: "Kimi K2.6" },
  { id: "minimax-m2.7", label: "MiniMax-M2.7" },
  { id: "minimax-m3", label: "MiniMax-M3" },
  { id: "deepseek-v4-flash", label: "DeepSeek V4 Flash" },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
  { id: "deepseek-v4-flash-0731", label: "DeepSeek V4 Flash 0731" },
  { id: "deepseek-v4-pro-0813", label: "DeepSeek V4 Pro 0813" },
  { id: "deepseek-v4-flash-202605", label: "DeepSeek V4 Flash (vendor direct)" },
  { id: "deepseek-v4-pro-202606", label: "DeepSeek V4 Pro (vendor direct)" },
  { id: "deepseek/deepseek-v4-flash-vision-exp", label: "DeepSeek V4 Flash Vision Exp" }
];

export const VIKI_API_PROVIDERS = [
  {
    provider: "deepseek-api",
    storageKey: "deepseek",
    label: "DeepSeek API",
    envKey: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-flash",
    models: DEEPSEEK_MODELS,
    defaultRegion: "global",
    regions: [{ id: "global", label: "Global", endpoint: "https://api.deepseek.com/chat/completions" }]
  },
  {
    provider: "tencent-token-plan-api",
    storageKey: "tencentTokenPlan",
    label: "Tencent Cloud Token Plan",
    envKey: "TENCENT_TOKEN_PLAN_API_KEY",
    defaultModel: "auto",
    models: TENCENT_TOKEN_PLAN_MODELS,
    defaultRegion: "guangzhou",
    regions: [
      { id: "guangzhou", label: "Guangzhou", endpoint: "https://tokenhub.tencentmaas.com/plan/v3/chat/completions" },
      { id: "singapore", label: "Singapore", endpoint: "https://tokenhub-intl.tencentmaas.com/plan/v3/chat/completions" }
    ]
  }
];

export function vikiProviderConfigPath(env = process.env) {
  return env.MY_WIKI_PROVIDERS_FILE || path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || env.USERPROFILE || os.homedir(), ".config"), "my-wiki", "providers.json");
}

export async function readVikiApiConfig(env = process.env, provider = "deepseek-api") {
  const definition = providerDefinition(provider);
  const saved = await readSavedProviders(env);
  const settings = saved[definition.storageKey] || {};
  const apiKey = String(env[definition.envKey] || settings.apiKey || "").trim();
  const region = definition.regions.some((item) => item.id === settings.region) ? settings.region : definition.defaultRegion;
  return {
    provider: definition.provider,
    label: definition.label,
    apiKey,
    endpoint: definition.regions.find((item) => item.id === region).endpoint,
    region,
    model: definition.models.some((item) => item.id === settings.model) ? settings.model : definition.defaultModel,
    reasoningEffort: ["low", "high", "max"].includes(settings.reasoningEffort) ? settings.reasoningEffort : "high"
  };
}

export async function vikiApiProviderInfo(env = process.env) {
  const providers = [];
  for (const definition of VIKI_API_PROVIDERS) {
    const config = await readVikiApiConfig(env, definition.provider).catch(() => null);
    if (config?.apiKey) providers.push(publicProviderInfo(definition, config));
  }
  const first = providers[0];
  return first ? { available: true, ...first, defaultProvider: first.provider, providers } : null;
}

export async function publicVikiApiSettings(env = process.env) {
  const providers = [];
  for (const definition of VIKI_API_PROVIDERS) {
    const config = await readVikiApiConfig(env, definition.provider);
    providers.push({
      provider: definition.provider,
      label: definition.label,
      configured: !!config.apiKey,
      keySource: String(env[definition.envKey] || "").trim() ? "environment" : config.apiKey ? "file" : "none",
      model: config.model,
      models: definition.models,
      reasoningEffort: config.reasoningEffort,
      region: config.region,
      regions: definition.regions.map(({ id, label }) => ({ id, label }))
    });
  }
  return { providers };
}

export function updateVikiApiSettings(patch, env = process.env) {
  const file = path.resolve(vikiProviderConfigPath(env));
  const pending = (pendingWrites.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const invalid = (message) => Object.assign(new Error(message), { status: 400 });
    if (!patch || typeof patch !== "object" || Array.isArray(patch)
      || Object.keys(patch).some((key) => !["provider", "apiKey", "removeKey", "model", "reasoningEffort", "region"].includes(key))) throw invalid("Invalid API settings");
    const definition = providerDefinition(patch.provider || "deepseek-api", invalid);
    if (patch.apiKey !== undefined && (typeof patch.apiKey !== "string" || patch.apiKey.length > 4096 || /[\s\x00-\x1f\x7f]/.test(patch.apiKey))) throw invalid("Invalid API key format");
    if (patch.removeKey !== undefined && typeof patch.removeKey !== "boolean") throw invalid("Invalid API key removal request");
    if (patch.removeKey && patch.apiKey) throw invalid("Cannot replace and remove a key together");
    if (patch.model !== undefined && !definition.models.some((item) => item.id === patch.model)) throw invalid("Unsupported API model");
    if (patch.reasoningEffort !== undefined && !["low", "high", "max"].includes(patch.reasoningEffort)) throw invalid("Invalid reasoning effort");
    if (patch.region !== undefined && !definition.regions.some((item) => item.id === patch.region)) throw invalid("Invalid API region");
    if (String(env[definition.envKey] || "").trim() && (patch.apiKey || patch.removeKey)) throw Object.assign(new Error("The API key is managed by the service environment"), { status: 409 });
    const saved = await readSavedProviders(env);
    const next = { ...(saved[definition.storageKey] || {}) };
    if (patch.apiKey) next.apiKey = patch.apiKey;
    if (patch.removeKey) delete next.apiKey;
    if (patch.model !== undefined) next.model = patch.model;
    if (patch.reasoningEffort !== undefined) next.reasoningEffort = patch.reasoningEffort;
    if (patch.region !== undefined) next.region = patch.region;
    const temporary = `${file}.${randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      await fs.writeFile(temporary, `${JSON.stringify({ ...saved, [definition.storageKey]: next }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await fs.rename(temporary, file);
    } finally { await fs.rm(temporary, { force: true }); }
    return publicVikiApiSettings(env);
  });
  pendingWrites.set(file, pending);
  void pending.finally(() => { if (pendingWrites.get(file) === pending) pendingWrites.delete(file); }).catch(() => {});
  return pending;
}

function providerDefinition(provider, invalid = (message) => Object.assign(new Error(message), { status: 400 })) {
  const definition = VIKI_API_PROVIDERS.find((item) => item.provider === provider);
  if (!definition) throw invalid("Unsupported API provider");
  return definition;
}

async function readSavedProviders(env) {
  try {
    const value = JSON.parse(await fs.readFile(vikiProviderConfigPath(env), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid My Wiki provider configuration");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return {};
    if (error instanceof SyntaxError) throw new Error("Cannot read My Wiki provider configuration");
    throw error;
  }
}

function publicProviderInfo(definition, config) {
  return {
    provider: definition.provider,
    label: definition.label,
    defaultModel: config.model,
    models: definition.models
  };
}
