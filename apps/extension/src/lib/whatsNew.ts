// One-time "what's new" notice after a Chrome Web Store auto-update. No tab is opened:
// the update leaves a "NEW" toolbar badge, the popup shows a card once, and the options
// page shows a "바뀐 점" banner with markers on the changed tabs/items. Each surface is
// dismissed on its own and the record is keyed by WHATS_NEW_ID, so the notice appears
// once per announcement — bump the id (and the copy in popup/options) for the next one.
//
// Fresh installs are stamped as already-seen: the onboarding wizard covers them, and a
// later update that carries the same announcement must not replay it.

export const WHATS_NEW_KEY = "kibitzer:whats-new:v1"
export const WHATS_NEW_ID = "2026-12-tempo"

export type WhatsNewSurface = "badge" | "popup" | "options"

export interface WhatsNewState {
  id: string
  /** true while that surface still has to show the notice. */
  badge: boolean
  popup: boolean
  options: boolean
}

/** The record onInstalled should write, or null to leave storage alone. Pure. */
export function whatsNewOnInstalled(
  reason: string | undefined,
  previousVersion: string | undefined,
  currentVersion: string,
  stored: WhatsNewState | null,
): WhatsNewState | null {
  if (reason === "install") {
    return stored ? null : { id: WHATS_NEW_ID, badge: false, popup: false, options: false }
  }
  if (reason !== "update") return null
  // Unpacked reloads (and same-version reinstalls) report "update" without a version change.
  if (previousVersion === currentVersion) return null
  if (stored?.id === WHATS_NEW_ID) return null
  return { id: WHATS_NEW_ID, badge: true, popup: true, options: true }
}

function coerce(raw: unknown): WhatsNewState | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== "string") return null
  return { id: r.id, badge: r.badge === true, popup: r.popup === true, options: r.options === true }
}

export async function getWhatsNew(): Promise<WhatsNewState | null> {
  const stored = await chrome.storage.local.get(WHATS_NEW_KEY)
  return coerce(stored[WHATS_NEW_KEY])
}

/** Whether `surface` should currently show the notice (only for the current announcement). */
export function isPending(state: WhatsNewState | null, surface: WhatsNewSurface): boolean {
  return state?.id === WHATS_NEW_ID && state[surface]
}

/** Retire the notice on the given surfaces. No-op when nothing is pending there. */
export async function dismissWhatsNew(...surfaces: WhatsNewSurface[]): Promise<void> {
  const state = await getWhatsNew()
  if (!state || !surfaces.some((s) => state[s])) return
  const next = { ...state }
  for (const s of surfaces) next[s] = false
  await chrome.storage.local.set({ [WHATS_NEW_KEY]: next })
}

/** onInstalled handler body: writes the record a fresh install / update calls for. */
export async function handleWhatsNewInstalled(
  details: { reason?: string; previousVersion?: string } | undefined,
  currentVersion: string,
): Promise<WhatsNewState | null> {
  const next = whatsNewOnInstalled(details?.reason, details?.previousVersion, currentVersion, await getWhatsNew())
  if (next) await chrome.storage.local.set({ [WHATS_NEW_KEY]: next })
  return next
}
