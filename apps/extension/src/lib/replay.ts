// Offline replay / counterfactual tuning — the serverless analog of the server's
// replay_session. It re-runs a recorded session (the structured event log, P2-2) under a
// different tau_ok, using the vendored pure logic (relevance threshold + reduceGauge), so
// "what if the threshold were X" can be answered from data instead of live trial-and-error.
//
// Everything here is pure and testable; the replay page feeds it events from IndexedDB or
// an imported JSONL file. No server, no DB connection.

import { reduceGauge } from "../core/gauge/reducer.ts"
import { defaultGaugeConfig, NUDGE_TEMPOS, type NudgeTempo } from "../core/gauge/config.ts"
import { initGaugeState } from "../core/gauge/types.ts"
import type { GaugeState } from "../core/gauge/types.ts"
import type { KibitzerEvent } from "./events.ts"

export interface ObserveRecord {
  ts: number
  pageKey: string
  score: number // recorded Tier-0 max-cosine
  tier0: string // recorded Tier-0 verdict at capture time
}

export interface PresencePoint {
  ts: number
  present: boolean
}

/** Pull the presence transitions (active↔inactive) out of the event log. Sparse: the runtime
 *  logs one only when presence actually changes. */
export function extractPresence(events: KibitzerEvent[]): PresencePoint[] {
  const out: PresencePoint[] = []
  for (const e of events) {
    if (e.type !== "presence") continue
    const d = e.data ?? {}
    if (typeof d.present !== "boolean") continue
    out.push({ ts: e.ts, present: d.present })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

/** Whether the user was present at time `t`, per the recorded transitions. Assumes present
 *  before the first transition (and when there are none — backward-compatible with old logs
 *  that predate presence logging). */
export function presentAt(presence: PresencePoint[], t: number): boolean {
  let present = true
  for (const p of presence) {
    if (p.ts > t) break
    present = p.present
  }
  return present
}

/** Pull the Tier-0 observations (with a numeric score) out of the raw event log. */
export function extractObserves(events: KibitzerEvent[]): ObserveRecord[] {
  const out: ObserveRecord[] = []
  for (const e of events) {
    if (e.type !== "observe") continue
    const d = e.data ?? {}
    if (typeof d.score !== "number") continue
    out.push({
      ts: e.ts,
      pageKey: typeof d.pageKey === "string" ? d.pageKey : "",
      score: d.score,
      tier0: typeof d.tier0 === "string" ? d.tier0 : "",
    })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

export interface TauPoint {
  tau: number
  ok: number
  drift: number
  flips: number // observations whose Tier-0 verdict differs from the recorded one
}

/** For each candidate tau_ok, re-threshold every observation's recorded score. */
export function tauSweep(observes: ObserveRecord[], taus: number[]): TauPoint[] {
  return taus.map((tau) => {
    let ok = 0
    let drift = 0
    let flips = 0
    for (const o of observes) {
      const verdict = o.score >= tau ? "OK" : "DRIFT"
      if (verdict === "OK") ok += 1
      else drift += 1
      if (o.tier0 && verdict !== o.tier0) flips += 1
    }
    return { tau, ok, drift, flips }
  })
}

/** A tempo in force from `ts` on — from the `goal` and `tempo` events the worker logs. */
export interface TempoPoint {
  ts: number
  tempo: NudgeTempo
}

/** Every recorded tempo, oldest first. Empty for logs that predate the setting. */
export function extractTempo(events: KibitzerEvent[]): TempoPoint[] {
  const points: TempoPoint[] = []
  for (const e of events) {
    const tempo = (e.data as { tempo?: unknown } | undefined)?.tempo
    if ((e.type === "goal" || e.type === "tempo") && NUDGE_TEMPOS.includes(tempo as NudgeTempo)) {
      points.push({ ts: e.ts, tempo: tempo as NudgeTempo })
    }
  }
  return points.sort((a, b) => a.ts - b.ts)
}

/** The tempo in force at `ts`. Before the first record the first one is the best guess. */
function tempoAt(timeline: TempoPoint[], ts: number): NudgeTempo {
  let current = timeline[0]?.tempo ?? "normal"
  for (const p of timeline) {
    if (p.ts > ts) break
    current = p.tempo
  }
  return current
}

export interface GaugeReplay {
  nagCount: number
  nagTimes: number[]
  series: Array<{ ts: number; s: number }>
}

const HEARTBEAT_MS = 60_000
const MAX_HEARTBEATS_PER_GAP = 60 // cap a single gap at ~1h of assumed presence

/** Re-run the gauge over the recorded observations at a given tau_ok, in degraded mode so
 *  nags fire from the embedding verdict alone (no LLM needed). Heartbeats are synthesized
 *  between observations to reconstruct the drain/recovery. When presence transitions are
 *  supplied, each synthesized minute is a heartbeat only if the user was present then, and an
 *  inactive rebase otherwise — so an away stretch (e.g. 39 min AFK) no longer drains S as if
 *  the user were actively drifting. Without presence data it falls back to assuming presence
 *  (long gaps still treated as inactive). */
export function replayGauge(
  observes: ObserveRecord[],
  tauOk: number,
  availableMinutes: number | null = null,
  presence: PresencePoint[] = [],
  // One tempo for the whole log, or the recorded timeline (extractTempo): a mid-session
  // change rescales the gauge from that point, exactly as the live worker did.
  tempo: NudgeTempo | TempoPoint[] = "normal",
): GaugeReplay {
  const configs = new Map<NudgeTempo, ReturnType<typeof defaultGaugeConfig>>()
  const configAt = (ts: number): ReturnType<typeof defaultGaugeConfig> => {
    const t = typeof tempo === "string" ? tempo : tempoAt(tempo, ts)
    let config = configs.get(t)
    if (!config) {
      config = defaultGaugeConfig(availableMinutes, t)
      configs.set(t, config)
    }
    return config
  }
  const presenceSorted = [...presence].sort((a, b) => a.ts - b.ts) // presentAt requires sorted
  let state: GaugeState = initGaugeState()
  const series: Array<{ ts: number; s: number }> = []
  const nagTimes: number[] = []

  const step = (event: Parameters<typeof reduceGauge>[1]): void => {
    const t = reduceGauge(state, event, configAt(event.ts))
    state = t.state
    for (const eff of t.effects) if (eff.type === "nag") nagTimes.push(event.ts)
  }

  let lastTs: number | null = null
  for (const o of observes) {
    if (lastTs != null) {
      const gap = o.ts - lastTs
      const beats = Math.floor(gap / HEARTBEAT_MS)
      if (beats > MAX_HEARTBEATS_PER_GAP) {
        step({ type: "inactive", ts: o.ts - 1 }) // long idle: rebase, don't integrate
      } else {
        for (let b = 1; b <= beats; b += 1) {
          const bt = lastTs + b * HEARTBEAT_MS
          // Only drain while the user was actually present; an away minute is an inactive
          // rebase (contract §5: inactive integrates nothing).
          step(presentAt(presenceSorted, bt) ? { type: "heartbeat", ts: bt } : { type: "inactive", ts: bt })
          series.push({ ts: state.updatedAt, s: state.s })
        }
      }
    }
    const verdict = o.score >= tauOk ? "OK" : "DRIFT"
    step({ type: "nav", pageKey: o.pageKey, verdict, r0: o.score, tauOk, degraded: true, ts: o.ts })
    series.push({ ts: o.ts, s: state.s })
    lastTs = o.ts
  }
  return { nagCount: nagTimes.length, nagTimes, series }
}
