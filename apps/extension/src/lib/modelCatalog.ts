// Provider model catalogs for the options "모델 추가" picker. The dropdown itself only
// shows the user's own list (providers.ts `models`); this module fetches each provider's
// full list on demand so the user can search it, and remembers when each id was first
// seen so newly released models can be flagged — never added or removed automatically.
//
// Fetched only on an explicit refresh, right after a key is added, or when the picker
// opens on a catalog older than CATALOG_STALE_MS. No background polling.

import { classifyProviderError, type ClassifiedProviderError } from "./providerHealth.ts"
import { profileFor, type ProviderId } from "./providers.ts"
import { ProviderHttpError, ProviderTimeoutError, readErrorBody } from "../providers/errors.ts"

const CATALOG_KEY = "kibitzer:model-catalog:v1"
const FETCH_TIMEOUT_MS = 15_000
/** A model first seen within this window is shown as "새 모델". */
export const NEW_MODEL_WINDOW_MS = 14 * 24 * 60 * 60_000
/** The picker refreshes a catalog by itself once it is this old. */
export const CATALOG_STALE_MS = 7 * 24 * 60 * 60_000
const ANTHROPIC_VERSION = "2023-06-01"

export interface CatalogModel {
  id: string
  /** Provider-reported release/creation time (ms), when the provider gives one. */
  created?: number
}

export interface ProviderCatalog {
  models: CatalogModel[]
  fetchedAt: number
  /** id → first time this extension saw it. 0 = present in the very first fetch. */
  firstSeen: Record<string, number>
}

export type CatalogStore = Partial<Record<ProviderId, ProviderCatalog>>

export type RefreshResult =
  | { ok: true; catalog: ProviderCatalog; newIds: string[] }
  | { ok: false; reason: "no-key" }
  | { ok: false; reason: "error"; error: ClassifiedProviderError }

// --- parsing ------------------------------------------------------------------------

// Not chat models: embeddings, image/video/audio generation, speech, moderation, legacy
// completion-only bases. Over-filtering is harmless — the picker still accepts any typed name.
const NON_CHAT = /embed|imagen|image|veo|sora|tts|whisper|transcribe|audio|realtime|speech|dall-e|moderation|aqa|davinci|babbage|rerank|robotics|computer-use|lyria|native-audio/i

function toMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value // seconds → ms
  }
  if (typeof value === "string") {
    const t = Date.parse(value)
    return Number.isFinite(t) ? t : undefined
  }
  return undefined
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    : []
}

/** Normalize one provider's catalog response to chat-capable model ids. Exported for tests. */
export function parseCatalog(provider: ProviderId, body: unknown): CatalogModel[] {
  const root = (body ?? {}) as Record<string, unknown>
  const out: CatalogModel[] = []
  const push = (id: unknown, created?: number): void => {
    if (typeof id !== "string" || !id.trim() || NON_CHAT.test(id)) return
    out.push(created ? { id: id.trim(), created } : { id: id.trim() })
  }
  if (provider === "gemini") {
    for (const m of asArray(root.models)) {
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : []
      if (!methods.includes("generateContent")) continue
      push(typeof m.name === "string" ? m.name.replace(/^models\//, "") : null)
    }
  } else if (provider === "ollama") {
    for (const m of asArray(root.models)) push(m.name ?? m.model, toMs(m.modified_at))
  } else if (provider === "openrouter") {
    for (const m of asArray(root.data)) {
      const id = typeof m.id === "string" ? m.id : ""
      if (id.endsWith(":batch")) continue
      const arch = (m.architecture ?? {}) as Record<string, unknown>
      const outputs = Array.isArray(arch.output_modalities) ? arch.output_modalities : ["text"]
      if (!outputs.includes("text")) continue
      push(id, toMs(m.created))
    }
  } else {
    // OpenAI-format /models (openai, deepseek, kimi) and Anthropic /v1/models.
    for (const m of asArray(root.data)) push(m.id, toMs(m.created ?? m.created_at))
  }
  const seen = new Set<string>()
  return out
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
}

function catalogHeaders(provider: ProviderId, key: string): Record<string, string> {
  if (!key) return {}
  if (provider === "gemini") return { "x-goog-api-key": key }
  if (provider === "claude") {
    return {
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
    }
  }
  return { authorization: `Bearer ${key}` }
}

/** Ollama Cloud and OpenRouter publish their catalogs without a key. */
export function catalogNeedsKey(provider: ProviderId): boolean {
  return provider !== "ollama" && provider !== "openrouter"
}

export async function fetchCatalog(
  provider: ProviderId,
  key: string,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<CatalogModel[]> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new ProviderTimeoutError(FETCH_TIMEOUT_MS)), FETCH_TIMEOUT_MS)
  try {
    const response = await fetchFn(profileFor(provider).modelsUrl, {
      method: "GET",
      headers: catalogHeaders(provider, key),
      signal: controller.signal,
    })
    if (!response.ok) throw new ProviderHttpError(response.status, await readErrorBody(response, [key]))
    return parseCatalog(provider, await response.json())
  } finally {
    clearTimeout(timeout)
  }
}

/** Fold a fresh fetch into the stored catalog: first-seen times survive, ids that left the
 *  catalog drop out of it (the user's own list is untouched). Exported for tests. */
export function mergeCatalog(
  previous: ProviderCatalog | undefined,
  models: CatalogModel[],
  now: number,
): { catalog: ProviderCatalog; newIds: string[] } {
  const firstSeen: Record<string, number> = {}
  const newIds: string[] = []
  for (const m of models) {
    const before = previous?.firstSeen[m.id]
    if (before !== undefined) firstSeen[m.id] = before
    else {
      // The first fetch ever is a baseline, not news.
      firstSeen[m.id] = previous ? now : 0
      if (previous) newIds.push(m.id)
    }
  }
  return { catalog: { models, fetchedAt: now, firstSeen }, newIds }
}

export function isNewModel(catalog: ProviderCatalog, id: string, now: number = Date.now()): boolean {
  const seen = catalog.firstSeen[id]
  return seen !== undefined && seen > 0 && now - seen < NEW_MODEL_WINDOW_MS
}

// --- storage ------------------------------------------------------------------------

export async function getCatalogs(): Promise<CatalogStore> {
  const stored = await chrome.storage.local.get(CATALOG_KEY)
  const value = stored[CATALOG_KEY]
  return value && typeof value === "object" ? (value as CatalogStore) : {}
}

export async function refreshCatalog(
  provider: ProviderId,
  keys: readonly string[],
  fetchFn?: typeof fetch,
  now: number = Date.now(),
): Promise<RefreshResult> {
  const key = keys.find(Boolean) ?? ""
  if (!key && catalogNeedsKey(provider)) return { ok: false, reason: "no-key" }
  let models: CatalogModel[]
  try {
    models = await fetchCatalog(provider, key, fetchFn)
  } catch (error) {
    return { ok: false, reason: "error", error: classifyProviderError(error) }
  }
  const store = await getCatalogs()
  const { catalog, newIds } = mergeCatalog(store[provider], models, now)
  await chrome.storage.local.set({ [CATALOG_KEY]: { ...store, [provider]: catalog } })
  return { ok: true, catalog, newIds }
}
