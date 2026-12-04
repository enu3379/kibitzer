// Model catalog parsing (per-provider shapes, non-chat filtering) and first-seen merging.

import assert from "node:assert/strict"
import test from "node:test"

const store: Record<string, unknown> = {}
;(globalThis as unknown as { chrome: unknown }).chrome = {
  storage: {
    local: {
      get: async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys]
        const out: Record<string, unknown> = {}
        for (const key of list) if (key in store) out[key] = store[key]
        return out
      },
      set: async (obj: Record<string, unknown>) => void Object.assign(store, obj),
      remove: async (key: string) => void delete store[key],
    },
  },
}

const { isNewModel, mergeCatalog, parseCatalog, refreshCatalog } = await import("./modelCatalog.ts")

test("gemini keeps generateContent models only, strips the models/ prefix", () => {
  const ids = parseCatalog("gemini", {
    models: [
      { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent", "countTokens"] },
      { name: "models/gemini-embedding-002", supportedGenerationMethods: ["embedContent"] },
      { name: "models/imagen-5", supportedGenerationMethods: ["predict"] },
      { name: "models/gemini-3.1-flash-lite-image", supportedGenerationMethods: ["generateContent"] },
    ],
  }).map((m) => m.id)
  assert.deepEqual(ids, ["gemini-3.8-flash"])
})

test("openrouter drops :batch twins and non-text outputs, newest first", () => {
  const models = parseCatalog("openrouter", {
    data: [
      { id: "a/old", created: 1_700_000_000, architecture: { output_modalities: ["text"] } },
      { id: "a/new", created: 1_790_000_000, architecture: { output_modalities: ["text"] } },
      { id: "a/new:batch", created: 1_790_000_000, architecture: { output_modalities: ["text"] } },
      { id: "a/painter", created: 1_790_000_000, architecture: { output_modalities: ["image"] } },
    ],
  })
  assert.deepEqual(models.map((m) => m.id), ["a/new", "a/old"])
  assert.equal(models[0].created, 1_790_000_000_000)
})

test("openai-format and anthropic lists filter speech/embedding models", () => {
  assert.deepEqual(
    parseCatalog("openai", { data: [{ id: "gpt-6-luna", created: 1 }, { id: "text-embedding-4" }, { id: "gpt-6-tts" }] })
      .map((m) => m.id),
    ["gpt-6-luna"],
  )
  const claude = parseCatalog("claude", { data: [{ id: "claude-haiku-5-5", created_at: "2026-10-08T00:00:00Z" }] })
  assert.equal(claude[0].id, "claude-haiku-5-5")
  assert.ok(claude[0].created)
})

test("first fetch is a baseline; later fetches flag only unseen ids as new", () => {
  const first = mergeCatalog(undefined, [{ id: "m1" }, { id: "m2" }], 1000)
  assert.deepEqual(first.newIds, [])
  assert.equal(isNewModel(first.catalog, "m1", 1000), false)

  const second = mergeCatalog(first.catalog, [{ id: "m2" }, { id: "m3" }], 5000)
  assert.deepEqual(second.newIds, ["m3"])
  assert.equal(isNewModel(second.catalog, "m3", 6000), true)
  assert.equal("m1" in second.catalog.firstSeen, false, "ids that left the catalog drop out of it")
  assert.equal(isNewModel(second.catalog, "m3", 5000 + 15 * 24 * 60 * 60_000), false, "new expires")
})

test("refreshCatalog needs a key where the provider does, and classifies HTTP failures", async () => {
  const noKey = await refreshCatalog("gemini", [])
  assert.deepEqual(noKey, { ok: false, reason: "no-key" })

  const failing = (async () =>
    new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 400 })) as typeof fetch
  const failed = await refreshCatalog("gemini", ["AIzaSyTestKey123456"], failing)
  assert.equal(failed.ok, false)
  if (!failed.ok && failed.reason === "error") {
    assert.equal(failed.error.kind, "request")
    assert.match(failed.error.raw ?? "", /API key not valid/)
  }

  let sentHeaders: Record<string, string> = {}
  const ok = (async (_url: unknown, init?: RequestInit) => {
    sentHeaders = (init?.headers ?? {}) as Record<string, string>
    return new Response(JSON.stringify({ models: [{ name: "gpt-oss:20b" }] }), { status: 200 })
  }) as typeof fetch
  const result = await refreshCatalog("ollama", [], ok)
  assert.equal(result.ok, true)
  assert.deepEqual(sentHeaders, {}, "a keyless public catalog sends no credentials")
})
