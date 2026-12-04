import { test } from "node:test"
import assert from "node:assert/strict"

const store = new Map<string, unknown>()
;(globalThis as unknown as { chrome: unknown }).chrome = {
  storage: {
    local: {
      get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v))
      },
    },
  },
}

const {
  WHATS_NEW_ID,
  WHATS_NEW_KEY,
  dismissWhatsNew,
  getWhatsNew,
  handleWhatsNewInstalled,
  isPending,
  whatsNewOnInstalled,
} = await import("./whatsNew.ts")

const all = { id: WHATS_NEW_ID, badge: true, popup: true, options: true }
const none = { id: WHATS_NEW_ID, badge: false, popup: false, options: false }

test("a version-changing update announces on every surface", () => {
  assert.deepEqual(whatsNewOnInstalled("update", "1.0.0", "1.1.0", null), all)
  assert.deepEqual(whatsNewOnInstalled("update", "1.0.0", "1.1.0", { ...none, id: "older" }), all)
})

test("unpacked reloads, repeat announcements and other reasons write nothing", () => {
  assert.equal(whatsNewOnInstalled("update", "1.1.0", "1.1.0", null), null)
  assert.equal(whatsNewOnInstalled("update", "1.0.0", "1.1.0", none), null)
  assert.equal(whatsNewOnInstalled("chrome_update", undefined, "1.1.0", null), null)
  assert.equal(whatsNewOnInstalled(undefined, undefined, "1.1.0", null), null)
})

test("a fresh install is stamped seen, so a later same-id update stays quiet", () => {
  assert.deepEqual(whatsNewOnInstalled("install", undefined, "1.1.0", null), none)
  assert.equal(whatsNewOnInstalled("install", undefined, "1.1.0", all), null)
})

test("isPending only fires for the current announcement", () => {
  assert.equal(isPending(all, "popup"), true)
  assert.equal(isPending({ ...all, id: "older" }, "popup"), false)
  assert.equal(isPending(null, "badge"), false)
})

test("surfaces are dismissed independently and survive a storage round trip", async () => {
  store.clear()
  assert.deepEqual(await handleWhatsNewInstalled({ reason: "update", previousVersion: "1.0.0" }, "1.1.0"), all)
  await dismissWhatsNew("badge")
  assert.deepEqual(await getWhatsNew(), { ...all, badge: false })
  await dismissWhatsNew("popup", "options")
  assert.deepEqual(await getWhatsNew(), none)
  // Re-running the update handler for the same announcement must not resurrect it.
  assert.equal(await handleWhatsNewInstalled({ reason: "update", previousVersion: "1.0.0" }, "1.1.0"), null)
})

test("a malformed stored record reads as absent", async () => {
  store.set(WHATS_NEW_KEY, { badge: true })
  assert.equal(await getWhatsNew(), null)
})
