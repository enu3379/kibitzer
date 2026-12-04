// Options AI 판정 pane — the per-provider "내 모델" list and the provider catalog.
//
// The model dropdown shows only the user's own list (a few ids). The provider's full
// catalog (tens to hundreds of ids) is only ever browsed in the "모델 추가" dialog, by
// search. Nothing is added or removed automatically: a model that left the catalog is
// flagged ⚠ and the user deletes it in "목록 편집".

import type { ProviderId, TierName } from "../lib/providers.ts"
import { PROVIDER_PROFILES } from "../lib/providers.ts"
import type { CatalogStore, ProviderCatalog, RefreshResult } from "../lib/modelCatalog.ts"
import { CATALOG_STALE_MS, catalogNeedsKey, isNewModel } from "../lib/modelCatalog.ts"

const TIER_LABEL: Record<TierName, string> = { tier1: "Tier 1", tier2: "Tier 2" }
const RENDER_LIMIT = 150

export interface ModelView {
  accounts: Partial<Record<ProviderId, readonly unknown[]>>
  routes: Record<TierName, { provider: ProviderId; model: string }>
  models: Record<ProviderId, string[]>
}

export interface ModelListHost {
  send: (message: Record<string, unknown>) => Promise<unknown>
  view: () => ModelView | null
  draft: () => Record<TierName, { provider: ProviderId; model: string }>
  /** A model-list mutation returned a fresh view — adopt it without touching drafts. */
  applyView: (view: ModelView) => void
  /** Picker opened from a tier dropdown: make the chosen model that tier's draft. */
  selectForTier: (tier: TierName, model: string) => void
  /** "키 연결" — open the provider's key form. */
  openKeyForm: (provider: ProviderId) => void
  /** Re-render the dropdowns and provider blocks (catalog / notice changed). */
  rerender: () => void
}

type Notice =
  | { kind: "result"; newIds: string[]; missing: string[] }
  | { kind: "error"; message: string; raw?: string }

let host: ModelListHost | null = null
let catalogs: CatalogStore = {}
const notices: Partial<Record<ProviderId, Notice>> = {}
const refreshing = new Set<ProviderId>()

// --- small DOM helpers (local copies; options.ts keeps its own) ----------------------

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}

function button(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", cls, text) as HTMLButtonElement
  b.type = "button"
  b.addEventListener("click", onClick)
  return b
}

function rawDetails(raw: string | undefined): HTMLElement | null {
  if (!raw) return null
  const details = document.createElement("details")
  details.className = "rawbody"
  details.appendChild(el("summary", undefined, "에러 원문 보기"))
  details.appendChild(el("pre", undefined, raw))
  return details
}

function labelOf(provider: ProviderId): string {
  return PROVIDER_PROFILES.find((p) => p.id === provider)?.label ?? provider
}

function ago(ts: number, now = Date.now()): string {
  const minutes = Math.floor((now - ts) / 60_000)
  if (minutes < 1) return "방금"
  if (minutes < 60) return `${minutes}분 전`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}시간 전`
  return `${Math.floor(hours / 24)}일 전`
}

function shortDate(ts: number | undefined): string {
  if (!ts) return ""
  const d = new Date(ts)
  return `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`
}

function hasKey(provider: ProviderId): boolean {
  return (host?.view()?.accounts[provider]?.length ?? 0) > 0
}

// --- read side used by the dropdown --------------------------------------------------

export function initModelLists(h: ModelListHost): void {
  host = h
}

export async function loadCatalogs(): Promise<void> {
  if (!host) return
  try {
    catalogs = ((await host.send({ type: "get-model-catalogs" })) as CatalogStore | undefined) ?? {}
  } catch {
    catalogs = {}
  }
}

/** True when a fetched catalog exists and no longer lists this id. */
export function isMissing(provider: ProviderId, model: string): boolean {
  const catalog = catalogs[provider]
  return !!catalog && catalog.models.length > 0 && !catalog.models.some((m) => m.id === model)
}

function missingFromList(provider: ProviderId): string[] {
  const list = host?.view()?.models[provider] ?? []
  return list.filter((m) => isMissing(provider, m))
}

/** Which tiers (saved or draft) use this provider+model. */
function usedBy(provider: ProviderId, model: string): TierName[] {
  const view = host?.view()
  const draft = host?.draft()
  return (["tier1", "tier2"] as const).filter((tier) => {
    const saved = view?.routes[tier]
    const d = draft?.[tier]
    return (saved?.provider === provider && saved.model === model) || (d?.provider === provider && d.model === model)
  })
}

// --- refresh ---------------------------------------------------------------------------

/** Fetch the provider's catalog. `quiet` (automatic refresh) records no notice when the
 *  result has nothing to report. */
export async function refreshProviderCatalog(provider: ProviderId, quiet = false): Promise<void> {
  if (!host || refreshing.has(provider)) return
  refreshing.add(provider)
  host.rerender()
  try {
    const result = (await host.send({ type: "refresh-model-catalog", provider })) as RefreshResult | undefined
    if (!result) throw new Error("no response")
    if (result.ok) {
      catalogs = { ...catalogs, [provider]: result.catalog }
      const missing = missingFromList(provider)
      if (!quiet || result.newIds.length > 0 || missing.length > 0) {
        notices[provider] = { kind: "result", newIds: result.newIds, missing }
      }
    } else if (result.reason === "error") {
      notices[provider] = { kind: "error", message: result.error.message, raw: result.error.raw }
    } else if (!quiet) {
      notices[provider] = { kind: "error", message: "API 키를 연결해야 전체 목록을 받아올 수 있어요" }
    }
  } catch {
    if (!quiet) notices[provider] = { kind: "error", message: "목록 요청에 실패했어요. 잠시 후 다시 시도해 주세요." }
  } finally {
    refreshing.delete(provider)
    host.rerender()
    renderOpenDialog()
  }
}

function canFetch(provider: ProviderId): boolean {
  return hasKey(provider) || !catalogNeedsKey(provider)
}

// --- provider block row ------------------------------------------------------------------

/** "내 모델 N개 · 목록 편집 · ＋ 모델 추가 · ↻ 새로고침" + the last refresh's notice. */
export function providerModelSection(provider: ProviderId): HTMLElement {
  const wrap = el("div", "msect")
  const row = el("div", "mlistrow")
  const count = host?.view()?.models[provider]?.length ?? 0
  row.appendChild(el("b", undefined, `내 모델 ${count}개`))
  const catalog = catalogs[provider]
  row.appendChild(
    el(
      "span",
      "mstat",
      refreshing.has(provider)
        ? "목록 받아오는 중…"
        : catalog
          ? `전체 목록 ${ago(catalog.fetchedAt)} 받아옴`
          : "전체 목록 아직 안 받아옴",
    ),
  )
  row.appendChild(button("mlink", "목록 편집", () => openModelDialog(provider, "manage")))
  row.appendChild(button("mlink", "＋ 모델 추가", () => openModelDialog(provider, "picker")))
  const refresh = button("mlink", "↻ 새로고침", () => void refreshProviderCatalog(provider))
  refresh.disabled = refreshing.has(provider) || !canFetch(provider)
  if (!canFetch(provider)) refresh.title = "API 키를 연결하면 목록을 받아올 수 있어요"
  row.appendChild(refresh)
  wrap.appendChild(row)

  const notice = notices[provider]
  if (notice) {
    const box = el("div", `mnotice${notice.kind === "error" ? " err" : ""}`)
    box.setAttribute("role", "status")
    const body = el("div", "mnotice-body")
    if (notice.kind === "error") {
      body.appendChild(el("span", undefined, `목록을 불러오지 못했어요 — ${notice.message}`))
      const raw = rawDetails(notice.raw)
      if (raw) body.appendChild(raw)
    } else {
      if (notice.newIds.length > 0) {
        const line = el("span")
        line.appendChild(el("b", undefined, `새 모델 ${notice.newIds.length}개`))
        line.appendChild(document.createTextNode("가 생겼어요 — 자동으로 추가하지 않아요. "))
        line.appendChild(button("mlink", "보러 가기", () => openModelDialog(provider, "picker", undefined, "new")))
        body.appendChild(line)
      }
      for (const id of notice.missing) {
        const line = el("span")
        line.appendChild(el("b", "mono", id))
        line.appendChild(
          document.createTextNode(`가 ${labelOf(provider)} 목록에서 사라졌어요. 지우지는 않았어요 — 판정이 실패하면 다른 모델로 바꿔 주세요.`),
        )
        body.appendChild(line)
      }
      if (notice.newIds.length === 0 && notice.missing.length === 0) {
        body.appendChild(el("span", undefined, "새로 바뀐 모델이 없어요."))
      }
    }
    box.appendChild(body)
    box.appendChild(button("mnotice-x", "×", () => {
      delete notices[provider]
      host?.rerender()
    }))
    box.lastElementChild?.setAttribute("aria-label", "알림 닫기")
    wrap.appendChild(box)
  }
  return wrap
}

// --- dialog ------------------------------------------------------------------------------

type DialogMode = "picker" | "manage"
type PickerFilter = "all" | "new" | "mine"

interface DialogState {
  provider: ProviderId
  mode: DialogMode
  /** Set when opened from a tier dropdown: "추가" also selects the model for that tier. */
  tier?: TierName
  filter: PickerFilter
  query: string
}

let dialogState: DialogState | null = null
let dialogEl: HTMLDialogElement | null = null

function ensureDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl
  const dialog = document.createElement("dialog")
  dialog.className = "mdialog"
  dialog.addEventListener("close", () => {
    dialogState = null
  })
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close() // backdrop
  })
  document.body.appendChild(dialog)
  dialogEl = dialog
  return dialog
}

export function openModelDialog(
  provider: ProviderId,
  mode: DialogMode,
  tier?: TierName,
  filter: PickerFilter = "all",
): void {
  dialogState = { provider, mode, tier, filter, query: "" }
  const dialog = ensureDialog()
  renderOpenDialog()
  if (!dialog.open) dialog.showModal()
  if (mode === "picker") {
    dialog.querySelector<HTMLInputElement>(".msearch input")?.focus()
    const catalog = catalogs[provider]
    const stale = !catalog || Date.now() - catalog.fetchedAt > CATALOG_STALE_MS
    if (stale && canFetch(provider)) void refreshProviderCatalog(provider, true)
  }
}

function closeDialog(): void {
  dialogEl?.close()
}

function renderOpenDialog(): void {
  if (!dialogEl || !dialogState) return
  // Keep the search box's focus and caret across re-renders.
  const active = document.activeElement
  const hadSearchFocus = active instanceof HTMLInputElement && active.dataset.role === "msearch"
  const caret = hadSearchFocus ? (active as HTMLInputElement).selectionStart : null
  dialogEl.textContent = ""
  dialogEl.appendChild(dialogState.mode === "picker" ? pickerBody(dialogState) : manageBody(dialogState))
  if (hadSearchFocus) {
    const input = dialogEl.querySelector<HTMLInputElement>("input[data-role='msearch']")
    input?.focus()
    if (input && caret != null) input.setSelectionRange(caret, caret)
  }
}

function dialogHead(title: string, sub?: string): HTMLElement {
  const head = el("div", "mdhead")
  const top = el("div", "mdtop")
  top.appendChild(el("h2", undefined, title))
  const close = button("mdclose", "×", closeDialog)
  close.setAttribute("aria-label", "닫기")
  top.appendChild(close)
  head.appendChild(top)
  if (sub) head.appendChild(el("p", "mdsub", sub))
  return head
}

async function mutate(message: Record<string, unknown>): Promise<boolean> {
  if (!host) return false
  try {
    const view = (await host.send(message)) as ModelView | undefined
    if (!view) return false
    host.applyView(view)
    renderOpenDialog()
    return true
  } catch {
    return false
  }
}

async function addAndMaybeSelect(state: DialogState, model: string): Promise<void> {
  const ok = await mutate({ type: "add-model", provider: state.provider, model })
  if (ok && state.tier && host) {
    host.selectForTier(state.tier, model)
    closeDialog()
  }
}

function pickerBody(state: DialogState): HTMLElement {
  const { provider } = state
  const frag = el("div", "mdbody")
  frag.appendChild(dialogHead(`${labelOf(provider)} 모델 추가`, state.tier ? `${TIER_LABEL[state.tier]}에 쓸 모델을 고르면 내 목록에 추가하고 바로 선택해요.` : undefined))

  const catalog: ProviderCatalog | undefined = catalogs[provider]
  const mine = new Set(host?.view()?.models[provider] ?? [])
  const top = el("div", "mdtools")

  // Status banner: never fetched / failed / no key.
  const notice = notices[provider]
  if (refreshing.has(provider) && !catalog) {
    top.appendChild(el("div", "mnotice", "전체 목록을 받아오는 중이에요…"))
  } else if (!catalog) {
    const box = el("div", "mnotice")
    if (!canFetch(provider)) {
      box.appendChild(el("span", "grow", "전체 목록을 아직 못 받아왔어요. API 키를 연결하면 제공자에서 직접 받아와요."))
      box.appendChild(button("mlink", "키 연결", () => {
        closeDialog()
        host?.openKeyForm(provider)
      }))
    } else if (notice?.kind === "error") {
      const body = el("div", "grow")
      body.appendChild(el("span", undefined, `목록을 불러오지 못했어요 — ${notice.message}`))
      const raw = rawDetails(notice.raw)
      if (raw) body.appendChild(raw)
      box.className = "mnotice err"
      box.appendChild(body)
    } else {
      box.appendChild(el("span", "grow", "전체 목록을 아직 안 받아왔어요."))
    }
    top.appendChild(box)
    if (!canFetch(provider) || notice?.kind === "error") {
      top.appendChild(el("p", "mdsub", "그 사이엔 내 목록과 빌드에 들어 있던 추천만 보여요."))
    }
  }

  const search = el("label", "msearch")
  search.innerHTML =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>'
  const input = document.createElement("input")
  input.type = "text"
  input.dataset.role = "msearch"
  input.placeholder = "모델 이름으로 검색"
  input.setAttribute("aria-label", "모델 검색")
  input.value = state.query
  input.addEventListener("input", () => {
    state.query = input.value
    renderOpenDialog()
  })
  search.appendChild(input)
  top.appendChild(search)

  const now = Date.now()
  const all: Array<{ id: string; date?: number; isNew: boolean }> = catalog
    ? catalog.models.map((m) => ({
        id: m.id,
        date: m.created ?? (catalog.firstSeen[m.id] || undefined),
        isNew: isNewModel(catalog, m.id, now),
      }))
    : [...mine].map((id) => ({ id, isNew: false }))
  const newCount = all.filter((m) => m.isNew).length
  const pills = el("div", "mpills")
  const pill = (filter: PickerFilter, text: string): void => {
    const b = button(`mpill${state.filter === filter ? " on" : ""}`, text, () => {
      state.filter = filter
      renderOpenDialog()
    })
    b.setAttribute("aria-pressed", String(state.filter === filter))
    pills.appendChild(b)
  }
  pill("all", "전체")
  pill("new", `새 모델 ${newCount}`)
  pill("mine", "내 목록에 있음")

  const q = state.query.trim().toLowerCase()
  const filtered = all.filter((m) => {
    if (state.filter === "new" && !m.isNew) return false
    if (state.filter === "mine" && !mine.has(m.id)) return false
    return !q || m.id.toLowerCase().includes(q)
  })
  pills.appendChild(el("span", "mcount", catalog ? `채팅 모델 ${all.length}개 중 ${filtered.length}개` : `${filtered.length}개`))
  top.appendChild(pills)
  frag.appendChild(top)

  const list = el("div", "mlist")
  for (const m of filtered.slice(0, RENDER_LIMIT)) {
    const row = el("div", "mitem")
    row.appendChild(el("span", "mono grow", m.id))
    if (m.isNew) row.appendChild(el("span", "mnew", "새 모델"))
    if (m.date) row.appendChild(el("span", "mdate", shortDate(m.date)))
    if (mine.has(m.id)) {
      if (state.tier) row.appendChild(button("madd", "선택", () => {
        host?.selectForTier(state.tier as TierName, m.id)
        closeDialog()
      }))
      else row.appendChild(el("span", "mmine", "✓ 내 목록"))
    } else {
      row.appendChild(button("madd", "추가", () => void addAndMaybeSelect(state, m.id)))
    }
    list.appendChild(row)
  }
  if (filtered.length > RENDER_LIMIT) {
    list.appendChild(el("p", "mdsub center", `${filtered.length - RENDER_LIMIT}개 더 있어요 — 검색어를 더 입력해 주세요.`))
  }
  if (filtered.length === 0) list.appendChild(el("p", "mdsub center", "맞는 모델이 없어요."))
  frag.appendChild(list)

  // Manual entry: any exact API name, catalog or not.
  const manual = el("div", "mmanual")
  const label = el("label", undefined, "목록에 없는 모델 이름 직접 입력")
  const field = document.createElement("input")
  field.type = "text"
  field.id = "mmanualInput"
  field.placeholder = "정확한 API 모델명"
  label.setAttribute("for", field.id)
  const addTyped = (): void => {
    const value = field.value.trim()
    if (value) void addAndMaybeSelect(state, value)
  }
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter") addTyped()
  })
  const line = el("div", "mmanual-row")
  line.appendChild(field)
  line.appendChild(button("madd", "추가", addTyped))
  manual.appendChild(label)
  manual.appendChild(line)
  frag.appendChild(manual)

  const foot = el("div", "mdfoot")
  foot.appendChild(
    el(
      "span",
      "grow mdsub",
      catalog
        ? `목록 기준: ${ago(catalog.fetchedAt)} ${labelOf(provider)}에서 받아옴 · 임베딩·이미지·음성 모델은 숨김`
        : "직접 입력한 모델은 연결 테스트로 바로 확인할 수 있어요.",
    ),
  )
  const refresh = button("mlink", refreshing.has(provider) ? "받아오는 중…" : "↻ 새로고침", () => void refreshProviderCatalog(provider))
  refresh.disabled = refreshing.has(provider) || !canFetch(provider)
  foot.appendChild(refresh)
  frag.appendChild(foot)
  return frag
}

function manageBody(state: DialogState): HTMLElement {
  const { provider } = state
  const frag = el("div", "mdbody")
  frag.appendChild(
    dialogHead(
      `${labelOf(provider)} · 내 모델 목록`,
      "드롭다운에 보일 모델만 남겨 두세요. 지운 모델은 언제든 '모델 추가'에서 다시 넣을 수 있어요.",
    ),
  )
  const list = el("div", "mlist")
  const models = host?.view()?.models[provider] ?? []
  let anyUsed = false
  for (const id of models) {
    const row = el("div", `mitem${isMissing(provider, id) ? " gone" : ""}`)
    row.appendChild(el("span", "mono grow", id))
    const tiers = usedBy(provider, id)
    for (const tier of tiers) row.appendChild(el("span", "muse", `${TIER_LABEL[tier]} 사용 중`))
    if (isMissing(provider, id)) row.appendChild(el("span", "mwarn", "⚠ 제공 목록에 없음"))
    const del = button("mdel", "삭제", () => void mutate({ type: "remove-model", provider, model: id }))
    if (tiers.length > 0) {
      anyUsed = true
      del.disabled = true
      del.title = "사용 중인 모델은 Tier를 다른 모델로 바꾼 뒤에 지울 수 있어요"
    }
    del.setAttribute("aria-label", `${id} 삭제`)
    row.appendChild(del)
    list.appendChild(row)
  }
  if (models.length === 0) list.appendChild(el("p", "mdsub center", "목록이 비어 있어요. '＋ 모델 추가'로 넣어 주세요."))
  frag.appendChild(list)

  const foot = el("div", "mdfoot col")
  if (anyUsed) foot.appendChild(el("span", "mdsub", "사용 중인 모델은 Tier를 다른 모델로 바꾼 뒤에 지울 수 있어요."))
  const actions = el("div", "mdactions")
  actions.appendChild(button("mlink", "＋ 모델 추가", () => openModelDialog(provider, "picker")))
  actions.appendChild(el("span", "grow"))
  actions.appendChild(button("mlink muted", "빌드 기본 추천으로 되돌리기", () => {
    if (!confirm("내 목록을 빌드에 들어 있던 추천 모델로 되돌릴까요? 사용 중인 모델은 남겨 둡니다.")) return
    void mutate({ type: "reset-models", provider })
  }))
  actions.appendChild(button("btn primary", "완료", closeDialog))
  foot.appendChild(actions)
  frag.appendChild(foot)
  return frag
}
