// Default gauge configuration — contract §8 placeholder knobs. NONE of these are
// calibrated; they are provisional until the D4 Replay CLI tunes them. Fixtures
// pin their own `config`, so these defaults are only used at runtime (shadow).

import type { GaugeConfig } from "./types.ts";

// Sublinear session-time anchor (contract §8). Fallback T_budget = 15 min.
const B_REF_SECONDS = 15 * 60;
const T_REF_SECONDS = 2 * 60 * 60;
const BUDGET_ALPHA = 0.585;
const MIN_TOTAL_SECONDS = 5 * 60;
const B_MAX_SECONDS = 30 * 60;
const FALLBACK_T_BUDGET_SECONDS = 15 * 60;

/** User-chosen nudge tempo (options "훈수 타이밍"). */
export type NudgeTempo = "fast" | "normal" | "slow";
export const NUDGE_TEMPOS: readonly NudgeTempo[] = ["fast", "normal", "slow"];

/** Time scale per tempo. Every time constant of the gauge dynamics — T_budget (drain/recover
 *  rates) and the inertia time constant τ_m — is multiplied by it, so the whole S/m curve is
 *  the same shape stretched in time: the scenario behaviour calibrated in issue #122 holds at
 *  every tempo, and the nudge and praise moments both scale by exactly this factor. */
export const TEMPO_SCALE: Record<NudgeTempo, number> = { fast: 0.5, normal: 1.0, slow: 1.5 };

/** Floor on the scaled T_budget: "fast" on a short goal must not drop below the point where
 *  the fixed costs (Tier 1/2 latency, a few seconds of misjudged page) start to dominate. */
const MIN_SCALED_T_BUDGET_SECONDS = 4 * 60;

const BASE_TAU_M_SECONDS = 300;

/** T_budget = clamp(B_ref * (goal / T_ref)^alpha, min_total, B_max). */
export function tBudgetSeconds(goalMinutes: number | null): number {
  // Guard null AND non-positive / non-finite (a negative goal would make Math.pow return NaN,
  // poisoning rDrain/rRecover = 100/NaN and paralysing the whole gauge).
  if (goalMinutes == null || !(goalMinutes > 0)) return FALLBACK_T_BUDGET_SECONDS;
  const raw = B_REF_SECONDS * Math.pow((goalMinutes * 60) / T_REF_SECONDS, BUDGET_ALPHA);
  return Math.min(B_MAX_SECONDS, Math.max(MIN_TOTAL_SECONDS, Math.round(raw)));
}

export function defaultGaugeConfig(goalMinutes: number | null = null, tempo: NudgeTempo = "normal"): GaugeConfig {
  // An unknown tempo (a corrupt or future stored value) behaves as "normal".
  const scale = Object.hasOwn(TEMPO_SCALE, tempo) ? TEMPO_SCALE[tempo] : 1;
  // The floor lifts only T_budget; τ_m keeps the tempo's own scale. Deliberate: the options
  // tooltip's "목표 30분 · 빠르게 약 3분 / 약 3분" was measured with exactly this pairing.
  const tBudget = Math.max(MIN_SCALED_T_BUDGET_SECONDS, tBudgetSeconds(goalMinutes) * scale);
  return {
    rDrain: 100 / tBudget,
    rRecover: 100 / tBudget,
    accel: [1.0, 1.5, 2.5],
    tauM: BASE_TAU_M_SECONDS * scale,
    tUp: [0.5, 0.8],
    tDown: [0.2, 0.5],
    kRecover: 2.45,
    recoverGamma: 3.0,
    recoverFMax: 6.0,
    gapCap: 90,
    rRenag: 40,
    bBackoff: 2.0,
    rRenagMax: 320,
    cArm: 20,
    cCelebrate: 80,
    rDismiss: 30,
    bRefund: 10,
    freshWindow: 600,
    degradedP: 3,
    degradedM: 0.25,
  };
}
