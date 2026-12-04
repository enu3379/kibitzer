// Popup: setup (goal + time) when no goal; active (S + goal + mode) once set; a session
// summary view after 종료하기 (stats snapshot + async Tier-2 persona recap).
// Settings, persona, Ollama, and debug tools live on the options page.

import { bandOf, formatDurationKo } from "../lib/sessionStats.ts"
import { sundialSVG } from "../lib/sundial.ts"
import { buildProviderWarn } from "../lib/providerHealthView.ts"
import { dismissWhatsNew, getWhatsNew, isPending } from "../lib/whatsNew.ts"
import type { ProviderHealthSnapshot } from "../lib/providerHealth.ts"
import type { HostSlice, SessionReport } from "../lib/sessionReport.ts"
import type { ComparisonDelta, SessionComparison } from "../lib/sessionHistory.ts"
import type { CardId } from "../lib/reportCards.ts"

interface StateResponse {
  goal: { text: string; availableMinutes: number | null; startedAt: number } | null
  s: number
  accelTier: number
  snoozedUntil?: number | null
  judgeEnabled?: boolean
  persona?: string
  personas?: Array<{ key: string; name: string }>
  health?: ProviderHealthSnapshot | null
  routeKeyless?: { tier1: boolean; tier2: boolean } | null
  // Restart policy (sessionRestore): a parked session the setup view offers to resume (②)
  // and the continue-banner event shown over the active view (①).
  suspended?: { text: string; minutes: number | null; downFrom: number; showHint: boolean } | null
  restoreNotice?: { at: number; gapMs: number } | null
}

interface SummaryTopPage {
  title: string
  host: string
  ms: number
  verdict: string
}

interface SummaryStats {
  goalText: string
  sessionMinutes: number
  activeMs: number
  pagesTotal: number
  pagesOk: number
  okRatio: number | null
  validMs: number
  nagCount: number
  topPage: SummaryTopPage | null
}

interface SessionSummary {
  epoch: number
  stats: SummaryStats
  report: SessionReport
  comparison: SessionComparison
  cards: CardId[]
  comment: { status: "pending" | "ready" | "fallback"; text: string | null }
  seen: boolean
  createdAt: number
}

const activeView = document.getElementById("active") as HTMLDivElement
const setupView = document.getElementById("setup") as HTMLDivElement
const summaryView = document.getElementById("summary") as HTMLDivElement
const goalTextEl = document.getElementById("goalText") as HTMLElement
const timeVisEl = document.getElementById("timeVis") as HTMLElement
const activeMeterEl = document.getElementById("activeMeter") as HTMLElement
const meterFillEl = document.getElementById("meterFill") as HTMLElement
const stateWordEl = document.getElementById("stateWord") as HTMLElement
const scoreNumEl = document.getElementById("scoreNum") as HTMLElement
const modeEl = document.getElementById("mode") as HTMLElement
const personaActiveEl = document.getElementById("personaActive") as HTMLElement
const providerWarnEl = document.getElementById("providerWarn") as HTMLElement
const goalInput = document.getElementById("goal") as HTMLInputElement
const minutesInput = document.getElementById("minutes") as HTMLInputElement
const startButton = document.getElementById("set") as HTMLButtonElement
const editButton = document.getElementById("edit") as HTMLButtonElement
const pauseButton = document.getElementById("pause") as HTMLButtonElement
const endButton = document.getElementById("end") as HTMLButtonElement
const sumGoalEl = document.getElementById("sumGoal") as HTMLElement
const sumRatioEl = document.getElementById("sumRatio") as HTMLElement
const sumRatioMeter = document.getElementById("sumRatioMeter") as HTMLElement
const sumTimeEl = document.getElementById("sumTime") as HTMLElement
const sumTimeMeter = document.getElementById("sumTimeMeter") as HTMLElement
const sumNagsEl = document.getElementById("sumNags") as HTMLElement
const sumTopWrap = document.getElementById("sumTopWrap") as HTMLElement
const sumTopTitleEl = document.getElementById("sumTopTitle") as HTMLElement
const sumTopDot = document.getElementById("sumTopDot") as HTMLElement
const sumTopMetaEl = document.getElementById("sumTopMeta") as HTMLElement
const sumMoreButton = document.getElementById("sumMore") as HTMLButtonElement
const sumCommentEl = document.getElementById("sumComment") as HTMLElement
const sumPersonaEl = document.getElementById("sumPersona") as HTMLElement
const sumCommentTextEl = document.getElementById("sumCommentText") as HTMLElement
const sumCommentNoteEl = document.getElementById("sumCommentNote") as HTMLElement
const sumReportEl = document.getElementById("sumReport") as HTMLElement
const sumDoneButton = document.getElementById("sumDone") as HTMLButtonElement

type View = "setup" | "active" | "summary"
let view: View = "setup"
let current: StateResponse | null = null
let currentSummary: SessionSummary | null = null
let commentRevealed = false

async function getState(): Promise<StateResponse | null> {
  try {
    return (await chrome.runtime.sendMessage({ type: "get-state" })) as StateResponse
  } catch {
    return null
  }
}

async function getSummary(): Promise<SessionSummary | null> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: "get-session-summary" })) as {
      summary?: SessionSummary | null
    }
    return res?.summary ?? null
  } catch {
    return null
  }
}

function renderMode(state: StateResponse): void {
  const on = Boolean(state.judgeEnabled)
  modeEl.textContent = on ? "● AI 판정 활성화" : "○ AI 판정 꺼짐 (제목 유사도만)"
  modeEl.classList.toggle("on", on)
}

function personaName(state: StateResponse | null): string {
  const found = state?.personas?.find((p) => p.key === state.persona)
  return found?.name ?? ""
}

function renderProviderWarn(state: StateResponse): void {
  const model = buildProviderWarn(
    state.health ?? { tier1: null, tier2: null },
    state.routeKeyless ?? { tier1: false, tier2: false },
    Date.now(),
  )
  providerWarnEl.replaceChildren()
  providerWarnEl.hidden = model.facts.length === 0
  if (model.facts.length === 0) return
  for (const fact of model.facts) {
    const line = document.createElement("div")
    line.className = fact.tone === "amber" ? "hint warn" : "hint err"
    line.textContent = fact.text // textContent: the message carries provider error text
    providerWarnEl.appendChild(line)
  }
  if (model.consequence) {
    const line = document.createElement("div")
    line.className = "hint gray"
    line.textContent = model.consequence
    providerWarnEl.appendChild(line)
  }
}

function showSetup(): void {
  view = "setup"
  setupView.hidden = false
  activeView.hidden = true
  summaryView.hidden = true
  if (current?.goal) {
    goalInput.value = current.goal.text
    minutesInput.value = current.goal.availableMinutes != null ? String(current.goal.availableMinutes) : ""
  }
  renderResume(current)
  void maybeShowGoalHint()
  goalInput.focus()
}

// --- suspended-session resume (경우 ② — 크롬 재시작으로 잠들어 있던 세션) -------------

const resumeWrap = document.getElementById("resumeWrap") as HTMLElement
const resumeBtn = document.getElementById("resumeBtn") as HTMLButtonElement
const resumeGoalEl = document.getElementById("resumeGoal") as HTMLElement
const resumeMetaEl = document.getElementById("resumeMeta") as HTMLElement
const suspendHintEl = document.getElementById("suspendHint") as HTMLElement
const suspendHintClose = document.getElementById("suspendHintClose") as HTMLButtonElement

/** "N분/시간/일 전" for the resume button's 중단 시점. */
function fmtAgo(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}분 전`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}시간 전`
  return `${Math.round(hours / 24)}일 전`
}

function renderResume(state: StateResponse | null): void {
  const suspended = state?.suspended ?? null
  resumeWrap.hidden = !suspended
  if (!suspended) return
  resumeGoalEl.textContent = suspended.text
  resumeMetaEl.textContent = `${fmtAgo(Date.now() - suspended.downFrom)} 중단${
    suspended.minutes != null ? ` · ${suspended.minutes}분 목표` : ""
  }`
  suspendHintEl.hidden = !suspended.showHint
}

resumeBtn.addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ type: "resume-session" })
  } catch {
    // SW not ready — fall through; the re-render below shows whatever state holds now.
  }
  render(await getState())
})

suspendHintClose.addEventListener("click", () => {
  suspendHintEl.hidden = true
  try {
    void chrome.runtime.sendMessage({ type: "suspend-hint-seen" })
  } catch {
    // Cosmetic flag — losing it only means the hint shows once more.
  }
})

// --- first-run goal hint (shown until the first goal is ever declared) --------------

const GOAL_DECLARED_KEY = "kibitzer:goal-ever-declared:v1"
const goalHintEl = document.getElementById("goalHint") as HTMLElement
const goalChipsEl = document.getElementById("goalChips") as HTMLElement

async function maybeShowGoalHint(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(GOAL_DECLARED_KEY)
    goalHintEl.hidden = goalChipsEl.hidden = Boolean(stored[GOAL_DECLARED_KEY])
  } catch {
    // Storage unavailable (standalone render) — keep the hint hidden.
  }
}

function retireGoalHint(): void {
  goalHintEl.hidden = goalChipsEl.hidden = true
  try {
    void chrome.storage.local.set({ [GOAL_DECLARED_KEY]: Date.now() })
  } catch {
    // Standalone render — nothing to persist.
  }
}

goalChipsEl.querySelectorAll<HTMLButtonElement>(".chip").forEach((chip) =>
  chip.addEventListener("click", () => {
    goalInput.value = chip.textContent ?? ""
    goalInput.focus()
  }),
)
document.getElementById("goalHintClose")?.addEventListener("click", retireGoalHint)

function isPaused(state: StateResponse | null): boolean {
  return state?.snoozedUntil != null && state.snoozedUntil > Date.now()
}

// Elapsed time over the budget as a ratio (0..∞, >1 = overtime), or null when the goal has no minutes.
function elapsedRatio(goal: NonNullable<StateResponse["goal"]>): number | null {
  if (goal.availableMinutes == null) return null
  const total = goal.availableMinutes * 60_000
  if (total <= 0) return null
  return Math.max(0, (Date.now() - goal.startedAt) / total)
}

// Overtime: the moon crosses the dome at 1/4 of the sun's pace (one traversal = 4× the budget).
const MOON_SLOWDOWN = 4

// Immersion band → active-gauge class + Korean state word (paused overrides the band).
function activeBand(s: number, paused: boolean): { cls: string; word: string } {
  if (paused) return { cls: "agauge paused", word: "일시정지" }
  const b = bandOf(s) // "ok" | "warn" | "bad"
  if (b === "ok") return { cls: "agauge", word: "집중" }
  if (b === "warn") return { cls: "agauge warn", word: "흔들림" }
  return { cls: "agauge bad", word: "이탈" }
}

function renderActive(state: StateResponse): void {
  const goal = state.goal
  if (!goal) return
  goalTextEl.textContent = goal.text

  const ratio = elapsedRatio(goal)
  if (ratio == null) {
    timeVisEl.hidden = true
    timeVisEl.innerHTML = ""
  } else {
    const night = ratio > 1
    const frac = night ? Math.min(1, (ratio - 1) / MOON_SLOWDOWN) : ratio
    timeVisEl.hidden = false
    timeVisEl.innerHTML = sundialSVG(frac, night)
  }

  const paused = isPaused(state)
  const b = activeBand(state.s, paused)
  activeMeterEl.className = b.cls
  meterFillEl.style.width = `${state.s}%`
  stateWordEl.innerHTML = `<span class="dot">●</span>${b.word}`
  scoreNumEl.textContent = String(state.s)
  pauseButton.textContent = paused ? "재개" : "일시정지"

  renderMode(state)
  personaActiveEl.textContent = personaName(state) ? `말투 · ${personaName(state)}` : ""
  renderProviderWarn(state)
  restoreBannerEl.hidden = !state.restoreNotice
}

// --- restart-continue banner (경우 ① — 5분 이내 재시작으로 세션이 이어진 직후) ---------

const restoreBannerEl = document.getElementById("restoreBanner") as HTMLElement
const restoreDefaultOff = document.getElementById("restoreDefaultOff") as HTMLButtonElement
const restoreNever = document.getElementById("restoreNever") as HTMLButtonElement

async function actOnRestoreBanner(action: "default-off" | "never-show"): Promise<void> {
  restoreBannerEl.hidden = true
  if (current?.restoreNotice) current.restoreNotice = null
  try {
    await chrome.runtime.sendMessage({ type: "restore-banner-action", action })
  } catch {
    // SW not ready — the banner reappears on the next poll if the flag survived.
  }
}

restoreDefaultOff.addEventListener("click", () => void actOnRestoreBanner("default-off"))
restoreNever.addEventListener("click", () => void actOnRestoreBanner("never-show"))

function showActive(state: StateResponse): void {
  view = "active"
  activeView.hidden = false
  setupView.hidden = true
  summaryView.hidden = true
  renderActive(state)
}

function render(state: StateResponse | null): void {
  current = state
  if (view === "summary") return // the summary stays up until 확인
  if (state?.goal) showActive(state)
  else showSetup()
}

// --- session summary view ---------------------------------------------------------

/** Fill a band-colored meter (구간색): ≥66 집중 / 33–65 흔들림 / <33 이탈; null = empty. */
function setMeter(meter: HTMLElement, pct: number | null): void {
  meter.classList.remove("warn", "bad", "empty")
  const fill = meter.querySelector(".fill") as HTMLElement | null
  if (!fill) return
  if (pct == null) {
    meter.classList.add("empty")
    fill.style.width = "0%"
    return
  }
  const clamped = Math.max(0, Math.min(100, pct))
  const band = bandOf(clamped)
  if (band !== "ok") meter.classList.add(band)
  fill.style.width = `${clamped}%`
}

function renderComment(summary: SessionSummary): void {
  const comment = summary.comment
  if (comment.status === "pending") {
    sumPersonaEl.textContent = ""
    sumCommentTextEl.textContent = "한 줄 평 준비 중…"
    sumCommentTextEl.classList.add("loading")
    sumCommentNoteEl.hidden = true
    return
  }
  sumCommentTextEl.classList.remove("loading")
  sumCommentTextEl.textContent = comment.text ?? ""
  if (comment.status === "ready") {
    const name = personaName(current)
    sumPersonaEl.textContent = name ? `${name}의 한 줄 평` : "한 줄 평"
    sumCommentNoteEl.hidden = true
  } else {
    sumPersonaEl.textContent = "세션 한 줄 평"
    sumCommentNoteEl.hidden = summary.stats.pagesTotal === 0
  }
}

function revealComment(): void {
  if (commentRevealed) return
  commentRevealed = true
  sumCommentEl.hidden = false
  sumMoreButton.textContent = "세션 더보기 ▴"
  sumMoreButton.setAttribute("aria-expanded", "true")
  if (currentSummary) renderComment(currentSummary)
}

function collapseComment(): void {
  commentRevealed = false
  sumCommentEl.hidden = true
  sumMoreButton.textContent = "세션 더보기 ▾"
  sumMoreButton.setAttribute("aria-expanded", "false")
}

// --- extended report cards (세션 더보기) -------------------------------------------
// Each card is boxed; only summary.cards are rendered (chosen per-session by the SW).

const SVG_NS = "http://www.w3.org/2000/svg"

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text // textContent: page titles/hosts are untrusted
  return node
}

/** A boxed card with an uppercase header; returns the box and its body to fill. */
function card(title: string): { box: HTMLElement; body: HTMLElement } {
  const box = el("div", "card")
  box.appendChild(el("div", "ch", title))
  const body = el("div")
  box.appendChild(body)
  return { box, body }
}

/** A host bar row: name · bar (width = value/max) · trailing value. */
function rankRow(name: string, pct: number, value: string, bad: boolean): HTMLElement {
  const row = el("div", bad ? "rank bad" : "rank")
  row.appendChild(el("span", "nm", name))
  const bar = el("span", "bar")
  const fill = el("i")
  fill.style.width = `${Math.max(4, Math.min(100, pct))}%`
  bar.appendChild(fill)
  row.appendChild(bar)
  row.appendChild(el("span", "vv", value))
  return row
}

/** A labelled metric with an optional trailing <small> and up/down color. */
function metric(label: string, main: string, sub?: string, trend?: "up" | "down"): HTMLElement {
  const mc = el("div", "mc")
  mc.appendChild(el("div", "mk", label))
  const v = el("div", "mv")
  v.appendChild(el("span", trend === "up" ? "up" : trend === "down" ? "dn" : undefined, main))
  if (sub) {
    v.appendChild(document.createTextNode(" "))
    v.appendChild(el("small", undefined, sub))
  }
  mc.appendChild(v)
  return mc
}

function metricGrid(items: HTMLElement[]): HTMLElement {
  const grid = el("div", "metrics")
  for (const it of items) grid.appendChild(it)
  return grid
}

/** One comparison delta as a colored chip; null delta → skipped. `betterWhenUp` decides
 *  which direction is green (valid ratio/time up = good; drift count up = bad). */
function deltaChip(label: string, value: number | null, unit: (v: number) => string, betterWhenUp: boolean): HTMLElement | null {
  if (value == null) return null
  const rounded = Math.round(value * 1000) / 1000
  if (rounded === 0) return el("span", "dchip flat", `${label} ±0`)
  const up = rounded > 0
  const good = up === betterWhenUp
  return el("span", `dchip ${good ? "good" : "bad"}`, `${label} ${up ? "▲" : "▼"}${unit(Math.abs(rounded))}`)
}

function deltaChips(d: ComparisonDelta): HTMLElement {
  const wrap = el("div", "cmp-chips")
  const chips = [
    deltaChip("유효율", d.okRatioDelta, (v) => `${Math.round(v * 100)}%p`, true),
    deltaChip("집중", d.validMsDelta, (v) => formatDurationKo(v), true),
    deltaChip("딴짓", d.driftVisitsDelta, (v) => `${Math.round(v)}`, false),
  ]
  for (const chip of chips) if (chip) wrap.appendChild(chip)
  return wrap
}

/** A Catmull-Rom smoothed path through the series (x = progress 0→100, y in [3,37] with
 *  padding so the eased curve can overshoot without clipping). */
function smoothCurvePath(series: number[]): string {
  const pts = series.map((s, i) => [
    (i / (series.length - 1)) * 100,
    3 + (1 - Math.max(0, Math.min(100, s)) / 100) * 34,
  ])
  if (pts.length < 2) return ""
  const d = [`M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`]
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1] ?? pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] ?? p2
    const c1x = p1[0] + (p2[0] - p0[0]) / 6
    const c1y = p1[1] + (p2[1] - p0[1]) / 6
    const c2x = p2[0] - (p3[0] - p1[0]) / 6
    const c2y = p2[1] - (p3[1] - p1[1]) / 6
    d.push(`C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`)
  }
  return d.join(" ")
}

/** A time-normalized overlay of this / previous / average immersion S curves. */
function sCurveChart(now: number[], last: number[] | null, avg: number[] | null): HTMLElement {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("class", "scurve")
  svg.setAttribute("viewBox", "0 0 100 40")
  svg.setAttribute("preserveAspectRatio", "none")
  const curve = (series: number[], color: string, width: string, dashed: boolean): void => {
    if (series.length < 2) return
    const path = document.createElementNS(SVG_NS, "path")
    path.setAttribute("d", smoothCurvePath(series))
    path.setAttribute("fill", "none")
    path.setAttribute("stroke", color)
    path.setAttribute("stroke-width", width)
    path.setAttribute("stroke-linejoin", "round")
    path.setAttribute("stroke-linecap", "round")
    path.setAttribute("vector-effect", "non-scaling-stroke")
    if (dashed) path.setAttribute("stroke-dasharray", "3 3")
    svg.appendChild(path)
  }
  if (avg) curve(avg, "#aaa", "1.5", true)
  if (last) curve(last, "#8a8a90", "1.5", false)
  curve(now, "#2b9e57", "2.5", false)
  return svg as unknown as HTMLElement
}

// --- per-card renderers (return the boxed card, or null when there's nothing to show) ---

function cardMischief(r: SessionReport): HTMLElement {
  const { box, body } = card("🙈 딴짓 리포트")
  if (r.driftVisits === 0) {
    body.appendChild(el("div", "none", "딴짓 없이 완주 🎉"))
    return box
  }
  const m = el("div", "mischief")
  m.appendChild(el("b", undefined, `${r.driftVisits}번`))
  m.appendChild(el("span", "u", "들락거림"))
  m.appendChild(el("span", "sep", "·"))
  m.appendChild(el("b", undefined, formatDurationKo(r.driftMs)))
  m.appendChild(el("span", "u", "샜어요"))
  body.appendChild(m)
  const maxVisits = Math.max(1, ...r.topDriftHosts.map((h) => h.visits))
  const ranks = el("div", "ranks")
  for (const h of r.topDriftHosts) {
    ranks.appendChild(rankRow(h.label, (h.visits / maxVisits) * 100, `${h.visits}번 · ${formatDurationKo(h.ms)}`, true))
  }
  body.appendChild(ranks)
  return box
}

function cardHighlight(r: SessionReport): HTMLElement | null {
  if (!r.mvp && !r.villain) return null
  const { box, body } = card("🏅 하이라이트")
  const hl = el("div", "hl")
  if (r.mvp) {
    const c = el("div", "hlc mvp")
    c.appendChild(el("div", "hk", "MVP"))
    c.appendChild(el("div", "hn", r.mvp.title || r.mvp.host))
    c.appendChild(el("div", "hs", `${formatDurationKo(r.mvp.ms)} 집중`))
    hl.appendChild(c)
  }
  if (r.villain) {
    const c = el("div", "hlc vil")
    c.appendChild(el("div", "hk", "빌런"))
    c.appendChild(el("div", "hn", r.villain.label))
    c.appendChild(el("div", "hs", `${formatDurationKo(r.villain.ms)} 헌납`))
    hl.appendChild(c)
  }
  body.appendChild(hl)
  return box
}

function cardSites(r: SessionReport): HTMLElement | null {
  if (!r.siteBars.length) return null
  const { box, body } = card("🕒 사이트별 시간")
  const maxMs = Math.max(1, ...r.siteBars.map((h: HostSlice) => h.ms))
  const ranks = el("div", "ranks")
  for (const h of r.siteBars) {
    ranks.appendChild(rankRow(h.label, (h.ms / maxMs) * 100, formatDurationKo(h.ms), h.verdict === "DRIFT"))
  }
  body.appendChild(ranks)
  return box
}

function cardCompare(title: string, d: ComparisonDelta | null): HTMLElement | null {
  if (!d) return null
  const { box, body } = card(title)
  body.appendChild(deltaChips(d))
  return box
}

function cardSCurve(r: SessionReport, c: SessionComparison): HTMLElement | null {
  if (r.sCurve.length < 2 || (!c.lastSCurve && !c.avgSCurve)) return null
  const { box, body } = card("📉 몰입 곡선 · 이번 vs 지난")
  body.appendChild(sCurveChart(r.sCurve, c.lastSCurve, c.avgSCurve))
  const legend = el("div", "scurve-legend")
  legend.appendChild(makeLegend("lg-now", "이번"))
  if (c.lastSCurve) legend.appendChild(makeLegend("lg-last", "지난"))
  if (c.avgSCurve) legend.appendChild(makeLegend("lg-avg", "평균"))
  body.appendChild(legend)
  return box
}

function makeLegend(cls: string, label: string): HTMLElement {
  const span = el("span", cls)
  span.appendChild(el("i"))
  span.appendChild(document.createTextNode(label))
  return span
}

function cardMetrics(title: string, items: Array<HTMLElement | null>): HTMLElement | null {
  const present = items.filter((x): x is HTMLElement => x != null)
  if (!present.length) return null
  const { box, body } = card(title)
  body.appendChild(metricGrid(present))
  return box
}

function trendLabel(t: "up" | "down" | "flat"): { text: string; trend?: "up" | "down" } {
  if (t === "up") return { text: "↑ 올라감", trend: "up" }
  if (t === "down") return { text: "↓ 흔들림", trend: "down" }
  return { text: "유지" }
}

function renderCard(id: CardId, summary: SessionSummary): HTMLElement | null {
  const r = summary.report
  const c = summary.comparison
  switch (id) {
    case "compare-last":
      return cardCompare("📊 지난번보다", c.vsLast)
    case "compare-avg":
      return cardCompare("📈 최근 평균 대비", c.vsAvg)
    case "scurve":
      return cardSCurve(r, c)
    case "mischief":
      return cardMischief(r)
    case "highlight":
      return cardHighlight(r)
    case "sites":
      return cardSites(r)
    case "focus":
      return cardMetrics("🎯 집중", [
        r.longestFocusMs > 0 ? metric("최장 집중 연속", formatDurationKo(r.longestFocusMs)) : null,
        r.timeToFirstDriftMs != null ? metric("첫 딴짓까지", formatDurationKo(r.timeToFirstDriftMs)) : metric("첫 딴짓까지", "딴짓 없음"),
        metric("방문한 사이트", `${r.distinctHosts}곳`),
      ])
    case "recovery":
      return cardMetrics("🔁 딴짓 회복", [
        r.avgDriftEpisodeMs != null ? metric("딴짓 후 복귀", `평균 ${formatDurationKo(r.avgDriftEpisodeMs)}`) : null,
        r.longestDriftMs > 0 ? metric("한 번 빠지면", formatDurationKo(r.longestDriftMs)) : null,
      ])
    case "rhythm": {
      const half = r.secondHalfTrend ? trendLabel(r.secondHalfTrend) : null
      return cardMetrics("🎚️ 리듬", [
        half ? metric("후반 집중력", half.text, undefined, half.trend) : null,
        r.driftClock ? metric("딴짓 시계", r.driftClock === "early" ? "초반에" : r.driftClock === "mid" ? "중반에" : "후반에") : null,
      ])
    }
    case "goalcard": {
      const goal =
        r.goalMinutes != null && r.goalMinutes > 0
          ? metric(
              "목표 대비",
              `${Math.round((r.activeMinutes / r.goalMinutes) * 100)}%`,
              `${r.goalMinutes}→${r.activeMinutes}분`,
              r.activeMinutes >= r.goalMinutes ? "up" : "down",
            )
          : null
      const ending = r.ending
        ? metric("세션 마무리", r.ending === "OK" ? "유효로 ✓" : "딴짓 중", undefined, r.ending === "OK" ? "up" : "down")
        : null
      return cardMetrics("📌 목표", [goal, ending])
    }
    case "gauge":
      return cardMetrics("📶 게이지", [
        r.lowestS != null ? metric("몰입 최저점", `${r.lowestS}점`) : null,
        r.awayCount > 0 ? metric("자리 비움", `${r.awayCount}번`) : null,
      ])
    default:
      return null
  }
}

function renderReport(summary: SessionSummary): void {
  sumReportEl.replaceChildren()
  for (const id of summary.cards) {
    const box = renderCard(id, summary)
    if (box) sumReportEl.appendChild(box)
  }
}

function showSummary(summary: SessionSummary): void {
  view = "summary"
  currentSummary = summary
  summaryView.hidden = false
  activeView.hidden = true
  setupView.hidden = true
  collapseComment()
  renderReport(summary)

  const stats = summary.stats
  sumGoalEl.textContent = stats.goalText
  if (stats.pagesTotal > 0) {
    const pct = Math.round((stats.okRatio ?? 0) * 100)
    sumRatioEl.innerHTML = `${stats.pagesOk}/${stats.pagesTotal} <small>· ${pct}%</small>`
    setMeter(sumRatioMeter, pct)
  } else {
    sumRatioEl.innerHTML = "<small>판정된 페이지 없음</small>"
    setMeter(sumRatioMeter, null)
  }

  // Denominator is ACTIVE browsing time, not wall-clock — a goal left open overnight must
  // not read as "54분 / 2012분".
  const activeMs = stats.activeMs
  const timePct = activeMs > 0 ? Math.min(100, Math.round((stats.validMs / activeMs) * 100)) : null
  sumTimeEl.innerHTML = `${formatDurationKo(stats.validMs)} <small>/ ${formatDurationKo(activeMs)}${
    timePct != null ? ` · ${timePct}%` : ""
  }</small>`
  setMeter(sumTimeMeter, stats.pagesTotal > 0 ? timePct : null)

  sumNagsEl.textContent = `${stats.nagCount}회`

  const top = stats.topPage
  if (top) {
    sumTopWrap.hidden = false
    sumTopTitleEl.textContent = top.title || top.host
    const ok = top.verdict === "OK"
    sumTopDot.classList.toggle("bad", !ok)
    // textContent (not innerHTML): title/host are page-controlled strings.
    sumTopMetaEl.textContent = `${ok ? "유효" : "이탈"} · ${top.host} · ${formatDurationKo(top.ms)}`
  } else {
    sumTopWrap.hidden = true
  }
  renderComment(summary)
}

// --- event wiring -----------------------------------------------------------------

startButton.addEventListener("click", async () => {
  const rawMinutes = minutesInput.value.trim()
  const minutes = rawMinutes ? Number.parseInt(rawMinutes, 10) : null
  await chrome.runtime.sendMessage({
    type: "set-goal",
    goal: goalInput.value,
    // Only a positive budget is meaningful; a 0/negative would poison the gauge config.
    minutes: minutes != null && Number.isFinite(minutes) && minutes > 0 ? minutes : null,
  })
  if (goalInput.value.trim()) retireGoalHint() // first goal ever declared → hint retires for good
  view = "setup" // leaving the summary implicitly once a new goal starts
  render(await getState())
})

editButton.addEventListener("click", showSetup)
pauseButton.addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ type: isPaused(current) ? "resume" : "pause" })
  } catch {
    // SW not ready / no receiver — fall through and re-render from the current state.
  }
  render(await getState())
})
endButton.addEventListener("click", async () => {
  let summary: SessionSummary | null = null
  try {
    const res = (await chrome.runtime.sendMessage({ type: "end-session" })) as {
      summary?: SessionSummary | null
    }
    summary = res?.summary ?? null
  } catch {
    summary = null
  }
  if (summary) showSummary(summary)
  else render(await getState())
})
sumMoreButton.addEventListener("click", () => {
  if (commentRevealed) collapseComment()
  else revealComment()
})
summaryView.addEventListener(
  "wheel",
  () => {
    if (view === "summary") revealComment()
  },
  { passive: true },
)
sumDoneButton.addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ type: "dismiss-session-summary" })
  } catch {
    // dismissal is cosmetic; still leave the view
  }
  currentSummary = null
  showSetup()
})
// --- post-update "what's new" card ------------------------------------------------

// Opening the popup is what retires the toolbar "NEW" badge; the card itself stays until
// 닫기/✕/설정에서 보기.
const whatsNewCard = document.getElementById("whatsNew") as HTMLElement
void (async () => {
  try {
    const state = await getWhatsNew()
    whatsNewCard.hidden = !isPending(state, "popup")
    await dismissWhatsNew("badge")
  } catch {
    // Storage unavailable (standalone render) — keep the card hidden.
  }
})()
function retireWhatsNew(): void {
  whatsNewCard.hidden = true
  void dismissWhatsNew("badge", "popup").catch(() => undefined)
}
document.getElementById("wnClose")?.addEventListener("click", retireWhatsNew)
document.getElementById("wnDismiss")?.addEventListener("click", retireWhatsNew)
document.getElementById("wnOpen")?.addEventListener("click", () => {
  retireWhatsNew()
  void chrome.runtime.openOptionsPage()
})

for (const id of ["openSettings", "openSettings2"]) {
  document.getElementById(id)?.addEventListener("click", () => chrome.runtime.openOptionsPage())
}

// Startup: shows the summary again when the popup was closed mid-recap (or before 확인).
void (async () => {
  const [state, summary] = await Promise.all([getState(), getSummary()])
  current = state
  if (!state?.goal && summary && !summary.seen) showSummary(summary)
  else render(state)
})()

// Poll the pending recap on a tighter cadence than the gauge refresh, so it surfaces
// promptly once the LLM lands (generation starts eagerly at 종료; this only cuts the
// display lag). Runs regardless of whether 더보기 is open, so the text is ready on reveal.
setInterval(async () => {
  if (view !== "summary" || currentSummary?.comment.status !== "pending") return
  const summary = await getSummary()
  if (summary && summary.epoch === currentSummary.epoch) {
    currentSummary = summary
    if (commentRevealed) renderComment(summary)
  }
}, 600)

// Live update every 1.5s: refresh S while the gauge shows.
setInterval(async () => {
  if (view === "summary") return
  if (activeView.hidden) return
  const state = await getState()
  if (!state?.goal) return
  current = state
  renderActive(state)
}, 1500)
