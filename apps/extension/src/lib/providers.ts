// Multi-provider judge configuration (options mockup v6). Credentials and routing are
// separate concerns: `accounts` holds a key pool per connected provider (same rotation
// semantics the Ollama-only config had), `routes` names which provider+model each tier
// uses. Migrates from the legacy kibitzer:ollama:v2 record on first read; the legacy
// record is left in place so a rollback build keeps working.
//
// Model presets are a starting snapshot, refreshed 2026-11-30 against OpenRouter's and
// Ollama Cloud's live catalogs plus vendor docs. They are NOT re-benchmarked like the
// 2026-07-28 judge study was, and this file may go unmaintained for long stretches: the
// UI copy therefore carries no prices, quotas or quality claims, and key links point at
// provider root domains only (deep paths move; domains rarely do).
// Every non-Claude provider speaks the OpenAI chat.completions format, so the wire
// adapters stay at two (openai + claude); Ollama keeps its tested native /api/chat path.
// Z.ai GLM was dropped after live testing: its free lane throws 1305 "overloaded" 429s
// erratically and the edge blocks non-browser UAs — not dependable as a preset.

export type ProviderId =
  | "ollama"
  | "gemini"
  | "openrouter"
  | "deepseek"
  | "claude"
  | "openai"
  | "kimi"

export type WireFormat = "ollama" | "openai" | "claude"

export interface ProviderProfile {
  id: ProviderId
  label: string
  /** Stable provider name used when automatically naming an API key. */
  keyNamePrefix: string
  chatUrl: string
  /** Model-catalog endpoint (GET) — feeds the options "모델 추가" picker. */
  modelsUrl: string
  /** Provider root domain — the user finds the key page from there. Deliberately not a
   *  deep link: those paths change and this list may not be updated. */
  keysUrl: string
  format: WireFormat
  /** Options-UI key placeholder, e.g. "sk-or-v1-…". */
  keyHint: string
  /** First entry is the tier default. Exact API model strings. */
  tier1Presets: readonly string[]
  tier2Presets: readonly string[]
  /** OpenAI-format wire quirks. */
  wire?: {
    maxTokensField?: "max_completion_tokens"
    omitTemperature?: boolean
    /** `reasoning_effort` for model names matching `models` only. */
    reasoningEffort?: { value: "low" | "medium" | "high"; models: RegExp }
  }
}

/** The provider a fresh install routes to. Gemini replaced Ollama Cloud on 2026-11-30:
 *  Ollama Cloud dropped its free plan (requests now answer 402 without credit), while a
 *  free Google AI Studio key still serves the Gemini presets. */
export const DEFAULT_PROVIDER: ProviderId = "gemini"

/** Ordered for the connect picker: default first. */
export const PROVIDER_PROFILES: readonly ProviderProfile[] = [
  {
    id: "gemini",
    label: "Gemini",
    keyNamePrefix: "Gemini",
    chatUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    modelsUrl: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    keysUrl: "https://aistudio.google.com",
    format: "openai",
    keyHint: "AIza…",
    tier1Presets: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
    tier2Presets: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-3.8-flash", "gemini-3.5-flash-lite"],
    // Gemini 3.x thinks at "medium" by default over the compat endpoint — enough to blow
    // a 30s probe. Gemma models served from the same endpoint reject the field.
    wire: { reasoningEffort: { value: "low", models: /^gemini-/ } },
  },
  {
    id: "ollama",
    label: "Ollama Cloud",
    keyNamePrefix: "Ollama",
    chatUrl: "https://ollama.com/api/chat",
    modelsUrl: "https://ollama.com/api/tags",
    keysUrl: "https://ollama.com",
    format: "ollama",
    keyHint: "ollama.com API 키",
    // nemotron-3-nano:30b and qwen3.5:397b left the cloud catalog (410).
    tier1Presets: ["gpt-oss:20b", "gemma4:31b", "nemotron-3-super"],
    tier2Presets: ["minimax-m3", "minimax-m3.1-flash", "deepseek-v4.1-flash"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyNamePrefix: "OpenRouter",
    chatUrl: "https://openrouter.ai/api/v1/chat/completions",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    keysUrl: "https://openrouter.ai",
    format: "openai",
    keyHint: "sk-or-v1-…",
    // The 2026-07-28 :free Tier-1 trio (nemotron nano, gpt-oss-20b, ling-3.0-flash) all
    // left the :free catalog. nemotron-3-super-120b stays: it passed the July case-F probe.
    tier1Presets: [
      "nvidia/nemotron-3.5-lightning:free",
      "google/gemma-4-26b-a4b-it:free",
      "nvidia/nemotron-3.5-lightning",
    ],
    tier2Presets: [
      "nvidia/nemotron-3-super-120b-a12b",
      "qwen/qwen3.8-flash",
      "google/gemma-4-31b-it:free",
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    keyNamePrefix: "DeepSeek",
    chatUrl: "https://api.deepseek.com/v1/chat/completions",
    modelsUrl: "https://api.deepseek.com/models",
    keysUrl: "https://platform.deepseek.com",
    format: "openai",
    keyHint: "sk-…",
    // "deepseek-flash" is DeepSeek's rolling alias for the newest Flash (V4.1).
    tier1Presets: ["deepseek-flash"],
    tier2Presets: ["deepseek-flash", "deepseek-v4-pro"],
  },
  {
    id: "claude",
    label: "Claude",
    keyNamePrefix: "Claude",
    chatUrl: "https://api.anthropic.com/v1/messages",
    modelsUrl: "https://api.anthropic.com/v1/models?limit=1000",
    keysUrl: "https://console.anthropic.com",
    format: "claude",
    keyHint: "sk-ant-…",
    tier1Presets: ["claude-haiku-5-5", "claude-sonnet-5-5"],
    tier2Presets: ["claude-sonnet-5-5"],
  },
  {
    id: "openai",
    label: "OpenAI",
    keyNamePrefix: "OpenAI",
    chatUrl: "https://api.openai.com/v1/chat/completions",
    modelsUrl: "https://api.openai.com/v1/models",
    keysUrl: "https://platform.openai.com",
    format: "openai",
    keyHint: "sk-…",
    tier1Presets: ["gpt-6-luna", "gpt-5.4-nano"],
    tier2Presets: ["gpt-6.1-terra", "gpt-6-luna"],
    // gpt-5.x+ rejects `max_tokens` (wants max_completion_tokens) and non-default temperature.
    wire: { maxTokensField: "max_completion_tokens", omitTemperature: true },
  },
  {
    id: "kimi",
    label: "Kimi (Moonshot)",
    keyNamePrefix: "Kimi",
    chatUrl: "https://api.moonshot.ai/v1/chat/completions",
    modelsUrl: "https://api.moonshot.ai/v1/models",
    keysUrl: "https://platform.moonshot.ai",
    format: "openai",
    keyHint: "sk-…",
    tier1Presets: ["kimi-k2.6"],
    tier2Presets: ["kimi-k3.1-pro", "kimi-k3"],
  },
]

export function profileFor(id: ProviderId): ProviderProfile {
  const profile = PROVIDER_PROFILES.find((p) => p.id === id)
  if (!profile) throw new Error(`unknown provider: ${id}`)
  return profile
}

/** Default API-key label: provider plus local calendar date and that provider's key number. */
export function defaultProviderKeyName(
  provider: ProviderId,
  existingKeyCount: number,
  date: Date = new Date(),
): string {
  const yymmdd = [date.getFullYear() % 100, date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("")
  return `${profileFor(provider).keyNamePrefix}-${yymmdd}-${existingKeyCount + 1}`
}

const PROVIDER_IDS = new Set<string>(PROVIDER_PROFILES.map((p) => p.id))

// --- storage ---------------------------------------------------------------------

const SETTINGS_KEY = "kibitzer:providers:v1"
const LEGACY_OLLAMA_KEY = "kibitzer:ollama:v2"

// Service-worker message handlers may overlap. Keep every settings read that can write
// migration metadata, and every read-modify-write mutation, in one FIFO chain.
let settingsOperationTail: Promise<void> = Promise.resolve()

function withSettingsLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = settingsOperationTail.then(operation)
  settingsOperationTail = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export type TierName = "tier1" | "tier2"

export interface StoredKey {
  id: string
  /** Display name — empty means the UI shows "키 N". */
  name: string
  value: string
  addedAt: number
}

export interface ProviderAccount {
  /** Rotation pool — the adapter advances to the next key on 401/403/429. */
  keys: StoredKey[]
}

export interface TierRoute {
  provider: ProviderId
  model: string
}

export interface JudgeSettings {
  /** A provider is "connected" iff it has an entry here (keys may still be empty). */
  accounts: Partial<Record<ProviderId, ProviderAccount>>
  routes: { tier1: TierRoute; tier2: TierRoute }
  /** Automatic key-based suggestions stop permanently after the user saves routes. */
  routesManuallyConfigured: boolean
  /** The first keyed non-default provider remains preferred while it still has a key. */
  automaticRouteProvider: ProviderId
  /** Per-provider "내 모델" list — what the model dropdown offers. Absent = the build's
   *  presets (seedModels), so a provider the user never curated tracks preset updates.
   *  Never pruned automatically: a model gone from the catalog is only flagged in the UI. */
  models: Partial<Record<ProviderId, string[]>>
}

/** The build's suggestion list for a provider: Tier-1 presets, then Tier-2 ones, deduped. */
export function seedModels(provider: ProviderId): string[] {
  const profile = profileFor(provider)
  return [...new Set([...profile.tier1Presets, ...profile.tier2Presets])]
}

/** The provider's model list as the dropdown shows it. */
export function modelListFor(settings: Pick<JudgeSettings, "models">, provider: ProviderId): string[] {
  return settings.models[provider] ?? seedModels(provider)
}

function coerceModelLists(value: unknown): JudgeSettings["models"] {
  const out: JudgeSettings["models"] = {}
  if (!value || typeof value !== "object") return out
  for (const [id, list] of Object.entries(value as Record<string, unknown>)) {
    if (!PROVIDER_IDS.has(id) || !Array.isArray(list)) continue
    const clean = list
      .filter((m): m is string => typeof m === "string")
      .map((m) => m.trim())
      .filter(Boolean)
    out[id as ProviderId] = [...new Set(clean)]
  }
  return out
}

export function defaultRoute(tier: TierName, provider: ProviderId = DEFAULT_PROVIDER): TierRoute {
  const profile = profileFor(provider)
  const presets = tier === "tier1" ? profile.tier1Presets : profile.tier2Presets
  return { provider, model: presets[0] }
}

function coerceKey(value: unknown): StoredKey | null {
  if (!value || typeof value !== "object") return null
  const k = value as Partial<StoredKey>
  if (typeof k.value !== "string" || !k.value.trim()) return null
  return {
    id: typeof k.id === "string" && k.id ? k.id : crypto.randomUUID(),
    name: typeof k.name === "string" ? k.name.trim() : "",
    value: k.value.trim(),
    addedAt: typeof k.addedAt === "number" ? k.addedAt : 0,
  }
}

function coerceRoute(value: unknown, tier: TierName): TierRoute {
  const r = (value ?? {}) as Partial<TierRoute>
  if (typeof r.provider !== "string" || !PROVIDER_IDS.has(r.provider)) {
    return defaultRoute(tier)
  }
  const provider = r.provider as ProviderId
  const model = typeof r.model === "string" && r.model.trim() ? r.model.trim() : null
  return model ? { provider, model } : defaultRoute(tier, provider)
}

function coerce(value: unknown): JudgeSettings {
  const v = (value ?? {}) as Partial<JudgeSettings>
  const accounts: JudgeSettings["accounts"] = {}
  const rawAccounts = (v.accounts ?? {}) as Record<string, unknown>
  for (const [id, account] of Object.entries(rawAccounts)) {
    if (!PROVIDER_IDS.has(id)) continue
    const keys = Array.isArray((account as ProviderAccount | undefined)?.keys)
      ? (account as ProviderAccount).keys.map(coerceKey).filter((k): k is StoredKey => k !== null)
      : []
    accounts[id as ProviderId] = { keys }
  }
  // The default provider is built in — always connected.
  accounts[DEFAULT_PROVIDER] ??= { keys: [] }
  const routes = {
    tier1: coerceRoute(v.routes?.tier1, "tier1"),
    tier2: coerceRoute(v.routes?.tier2, "tier2"),
  }
  const hasNonDefaultRoute = (["tier1", "tier2"] as const).some((tier) => {
    const fallback = defaultRoute(tier)
    return routes[tier].provider !== fallback.provider || routes[tier].model !== fallback.model
  })
  const hasExistingKeys = Object.values(accounts).some((account) => (account?.keys.length ?? 0) > 0)
  const inferredAutomaticProvider =
    routes.tier1.provider === routes.tier2.provider ? routes.tier1.provider : DEFAULT_PROVIDER
  return {
    accounts,
    routes,
    // Existing non-default routes predate this flag and must be treated as a user choice.
    routesManuallyConfigured:
      typeof v.routesManuallyConfigured === "boolean"
        ? v.routesManuallyConfigured
        : hasNonDefaultRoute || hasExistingKeys,
    automaticRouteProvider:
      typeof v.automaticRouteProvider === "string" && PROVIDER_IDS.has(v.automaticRouteProvider)
        ? (v.automaticRouteProvider as ProviderId)
        : inferredAutomaticProvider,
    models: coerceModelLists(v.models),
  }
}

/** One-time import of the legacy Ollama-only config (keys → rotation pool, models → routes). */
function fromLegacy(value: unknown): JudgeSettings {
  const legacy = (value ?? {}) as { apiKeys?: unknown; tier1Model?: unknown; tier2Model?: unknown }
  const now = Date.now()
  const keys: StoredKey[] = (Array.isArray(legacy.apiKeys) ? legacy.apiKeys : [])
    .map((k) => (typeof k === "string" ? k.trim() : ""))
    .filter(Boolean)
    .map((value, index) => ({
      id: crypto.randomUUID(),
      name: `키 ${index + 1}`,
      value,
      addedAt: now,
    }))
  const model = (raw: unknown, tier: TierName): string =>
    typeof raw === "string" && raw.trim() ? raw.trim() : defaultRoute(tier, "ollama").model
  const routes = {
    tier1: { provider: "ollama" as const, model: model(legacy.tier1Model, "tier1") },
    tier2: { provider: "ollama" as const, model: model(legacy.tier2Model, "tier2") },
  }
  return {
    accounts: { ollama: { keys } },
    routes,
    routesManuallyConfigured: (["tier1", "tier2"] as const).some(
      (tier) => routes[tier].model !== defaultRoute(tier, "ollama").model,
    ),
    automaticRouteProvider: "ollama",
    models: {},
  }
}

async function readJudgeSettings(): Promise<JudgeSettings> {
  const stored = await chrome.storage.local.get([SETTINGS_KEY, LEGACY_OLLAMA_KEY])
  if (stored[SETTINGS_KEY] !== undefined) {
    const raw = stored[SETTINGS_KEY] as Partial<JudgeSettings> | null
    const settings = coerce(raw)
    const hasAutomaticMetadata =
      raw !== null &&
      typeof raw === "object" &&
      typeof raw.routesManuallyConfigured === "boolean" &&
      typeof raw.automaticRouteProvider === "string" &&
      PROVIDER_IDS.has(raw.automaticRouteProvider)
    if (!hasAutomaticMetadata) {
      applyAutomaticRoutes(settings)
      return saveJudgeSettings(settings)
    }
    // Automatic routes follow the CURRENT presets: a build that changes the default
    // provider or retires a preset model must not leave untouched routes pointing at the
    // old (possibly removed — 410) model. Manually saved routes are never rewritten.
    if (!settings.routesManuallyConfigured) {
      const before = JSON.stringify(settings.routes)
      applyAutomaticRoutes(settings)
      if (JSON.stringify(settings.routes) !== before) return saveJudgeSettings(settings)
    }
    return settings
  }
  const migrated = coerce(
    stored[LEGACY_OLLAMA_KEY] !== undefined ? fromLegacy(stored[LEGACY_OLLAMA_KEY]) : {},
  )
  await chrome.storage.local.set({ [SETTINGS_KEY]: migrated })
  return migrated
}

export function getJudgeSettings(): Promise<JudgeSettings> {
  return withSettingsLock(readJudgeSettings)
}

async function saveJudgeSettings(settings: JudgeSettings): Promise<JudgeSettings> {
  const merged = coerce(settings)
  await chrome.storage.local.set({ [SETTINGS_KEY]: merged })
  return merged
}

/** Pick the first provider the user supplied a key for. The default provider always wins
 *  once it has a key; otherwise the earliest other key establishes a stable default. */
function suggestedProvider(settings: JudgeSettings): ProviderId {
  if ((settings.accounts[DEFAULT_PROVIDER]?.keys.length ?? 0) > 0) return DEFAULT_PROVIDER

  const preferred = settings.automaticRouteProvider
  if (preferred !== DEFAULT_PROVIDER && (settings.accounts[preferred]?.keys.length ?? 0) > 0) {
    return preferred
  }

  let first: { provider: ProviderId; addedAt: number } | null = null
  for (const [id, account] of Object.entries(settings.accounts)) {
    if (id === DEFAULT_PROVIDER) continue
    const addedAt = account?.keys[0]?.addedAt
    if (addedAt === undefined) continue
    // Object insertion order breaks the rare Date.now() tie in favor of the provider
    // whose account/key was created first.
    if (!first || addedAt < first.addedAt) first = { provider: id as ProviderId, addedAt }
  }
  return first?.provider ?? DEFAULT_PROVIDER
}

function applyAutomaticRoutes(settings: JudgeSettings): void {
  if (settings.routesManuallyConfigured) return
  const provider = suggestedProvider(settings)
  settings.automaticRouteProvider = provider
  settings.routes.tier1 = defaultRoute("tier1", provider)
  settings.routes.tier2 = defaultRoute("tier2", provider)
}

// --- mutations (options UI) ------------------------------------------------------

export function connectProvider(provider: ProviderId): Promise<JudgeSettings> {
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    settings.accounts[provider] ??= { keys: [] }
    return saveJudgeSettings(settings)
  })
}

/** Disconnect removes the account AND its keys; tiers routed to it fall back to the
 *  default-provider routes. The default provider itself is built in and cannot be disconnected. */
export function disconnectProvider(
  provider: ProviderId,
  protectRoutedProvider = false,
): Promise<JudgeSettings> {
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    if (provider === DEFAULT_PROVIDER) return settings
    if (
      protectRoutedProvider &&
      (settings.routes.tier1.provider === provider || settings.routes.tier2.provider === provider)
    ) return settings
    delete settings.accounts[provider]
    for (const tier of ["tier1", "tier2"] as const) {
      if (settings.routes[tier].provider === provider) {
        settings.routes[tier] = defaultRoute(tier)
      }
    }
    applyAutomaticRoutes(settings)
    return saveJudgeSettings(settings)
  })
}

export function addProviderKey(
  provider: ProviderId,
  name: string,
  value: string,
): Promise<JudgeSettings> {
  const trimmed = value.trim()
  if (!trimmed) return getJudgeSettings()
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    const account = (settings.accounts[provider] ??= { keys: [] })
    account.keys.push({
      id: crypto.randomUUID(),
      name: name.trim() || defaultProviderKeyName(provider, account.keys.length),
      value: trimmed,
      addedAt: Date.now(),
    })
    applyAutomaticRoutes(settings)
    return saveJudgeSettings(settings)
  })
}

export function removeProviderKey(
  provider: ProviderId,
  keyId: string,
  protectRoutedLastKey = false,
): Promise<JudgeSettings> {
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    const account = settings.accounts[provider]
    const removesLastRoutedKey =
      protectRoutedLastKey &&
      account?.keys.length === 1 &&
      account.keys[0]?.id === keyId &&
      (settings.routes.tier1.provider === provider || settings.routes.tier2.provider === provider)
    if (removesLastRoutedKey) return settings
    if (account) account.keys = account.keys.filter((k) => k.id !== keyId)
    applyAutomaticRoutes(settings)
    return saveJudgeSettings(settings)
  })
}

export function setRoutes(
  routes: Partial<Record<TierName, Partial<TierRoute>>>,
  requireComplete = false,
): Promise<JudgeSettings> {
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    for (const tier of ["tier1", "tier2"] as const) {
      const patch = routes[tier]
      if (!patch) continue
      settings.routes[tier] = coerceRoute({ ...settings.routes[tier], ...patch }, tier)
    }
    if (
      requireComplete &&
      (["tier1", "tier2"] as const).some((tier) => {
        const route = settings.routes[tier]
        return !route.model.trim() || (settings.accounts[route.provider]?.keys.length ?? 0) === 0
      })
    ) return await readJudgeSettings()
    settings.routesManuallyConfigured = true
    // A routed model is always on its provider's list, so the dropdown can show it.
    for (const tier of ["tier1", "tier2"] as const) {
      const { provider, model } = settings.routes[tier]
      const list = modelListFor(settings, provider)
      if (!list.includes(model)) settings.models[provider] = [...list, model]
    }
    return saveJudgeSettings(settings)
  })
}

/** Add a model to the provider's list (picker "추가" or a typed name). Idempotent. */
export function addModel(provider: ProviderId, model: string): Promise<JudgeSettings> {
  const trimmed = model.trim()
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    const list = modelListFor(settings, provider)
    if (!trimmed || list.includes(trimmed)) return settings
    settings.models[provider] = [...list, trimmed]
    return saveJudgeSettings(settings)
  })
}

/** Remove a model from the provider's list. A model a SAVED route uses is refused — the
 *  user switches the tier first (the UI also guards the unsaved draft). */
export function removeModel(provider: ProviderId, model: string): Promise<JudgeSettings> {
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    const inUse = (["tier1", "tier2"] as const).some(
      (tier) => settings.routes[tier].provider === provider && settings.routes[tier].model === model,
    )
    if (inUse) return settings
    settings.models[provider] = modelListFor(settings, provider).filter((m) => m !== model)
    return saveJudgeSettings(settings)
  })
}

/** Back to the build's suggestions, keeping any model a saved route still uses. */
export function resetModels(provider: ProviderId): Promise<JudgeSettings> {
  return withSettingsLock(async () => {
    const settings = await readJudgeSettings()
    const seed = seedModels(provider)
    const routed = (["tier1", "tier2"] as const)
      .map((tier) => settings.routes[tier])
      .filter((route) => route.provider === provider && !seed.includes(route.model))
      .map((route) => route.model)
    if (routed.length === 0) delete settings.models[provider]
    else settings.models[provider] = [...seed, ...new Set(routed)]
    return saveJudgeSettings(settings)
  })
}

// --- read-side helpers -----------------------------------------------------------

export function routeKeys(settings: JudgeSettings, tier: TierName): string[] {
  const account = settings.accounts[settings.routes[tier].provider]
  return (account?.keys ?? []).map((k) => k.value)
}

/** Key value shown in the UI: head + tail only, the middle never leaves the worker. */
export function maskKeyValue(value: string): string {
  if (value.length <= 8) return `${value.slice(0, 2)}····`
  return `${value.slice(0, 4)}····${value.slice(-4)}`
}

export interface PublicStoredKey {
  id: string
  name: string
  masked: string
  addedAt: number
}

export interface PublicJudgeSettings {
  accounts: Partial<Record<ProviderId, PublicStoredKey[]>>
  routes: { tier1: TierRoute; tier2: TierRoute }
  /** Resolved model list for every provider (seeded where the user never curated). */
  models: Record<ProviderId, string[]>
}

export function toPublicSettings(settings: JudgeSettings): PublicJudgeSettings {
  const accounts: PublicJudgeSettings["accounts"] = {}
  for (const [id, account] of Object.entries(settings.accounts)) {
    accounts[id as ProviderId] = (account?.keys ?? []).map((k) => ({
      id: k.id,
      name: k.name,
      masked: maskKeyValue(k.value),
      addedAt: k.addedAt,
    }))
  }
  const models = {} as Record<ProviderId, string[]>
  for (const profile of PROVIDER_PROFILES) models[profile.id] = modelListFor(settings, profile.id)
  return { accounts, routes: settings.routes, models }
}
