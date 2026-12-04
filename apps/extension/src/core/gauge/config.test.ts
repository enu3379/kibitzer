import assert from "node:assert/strict"
import test from "node:test"

import { defaultGaugeConfig, tBudgetSeconds } from "./config.ts"

test("tBudgetSeconds falls back for non-positive / non-finite input (no NaN)", () => {
  const fallback = tBudgetSeconds(null)
  assert.equal(tBudgetSeconds(-5), fallback, "negative → fallback")
  assert.equal(tBudgetSeconds(0), fallback, "zero → fallback")
  assert.equal(tBudgetSeconds(Number.NaN), fallback, "NaN → fallback")
  assert.ok(Number.isFinite(tBudgetSeconds(-5)))
})

test("defaultGaugeConfig produces finite drain/recover rates for a negative budget", () => {
  const cfg = defaultGaugeConfig(-5)
  assert.ok(Number.isFinite(cfg.rDrain), `rDrain=${cfg.rDrain}`)
  assert.ok(Number.isFinite(cfg.rRecover), `rRecover=${cfg.rRecover}`)
})

test("tempo stretches every gauge time constant by the same factor", () => {
  const normal = defaultGaugeConfig(120, "normal")
  const fast = defaultGaugeConfig(120, "fast")
  const slow = defaultGaugeConfig(120, "slow")
  assert.deepEqual(defaultGaugeConfig(120), normal, "normal is the default tempo")
  // rates are 100 / T_budget, so a 0.5x time scale doubles them; tau_m scales with time.
  assert.ok(Math.abs(fast.rDrain - normal.rDrain * 2) < 1e-12)
  assert.ok(Math.abs(fast.rRecover - normal.rRecover * 2) < 1e-12)
  assert.equal(fast.tauM, normal.tauM * 0.5)
  assert.ok(Math.abs(slow.rDrain - normal.rDrain / 1.5) < 1e-12)
  assert.equal(slow.tauM, normal.tauM * 1.5)
  // The shape knobs (#122) are untouched.
  for (const cfg of [fast, slow]) {
    assert.equal(cfg.kRecover, normal.kRecover)
    assert.equal(cfg.recoverGamma, normal.recoverGamma)
    assert.deepEqual(cfg.accel, normal.accel)
  }
})

test("a fast tempo on a short goal never drops T_budget below four minutes", () => {
  // 30-minute goal: T_budget 400 s; fast would make it 200 s — floored to 240 s.
  assert.equal(tBudgetSeconds(30), 400)
  assert.ok(Math.abs(defaultGaugeConfig(30, "fast").rDrain - 100 / 240) < 1e-12)
  assert.ok(Math.abs(defaultGaugeConfig(30, "normal").rDrain - 100 / 400) < 1e-12)
})

test("an unknown stored tempo behaves as normal", () => {
  assert.deepEqual(defaultGaugeConfig(60, "bogus" as never), defaultGaugeConfig(60, "normal"))
})

test("the floor lifts only T_budget; tau_m keeps the tempo scale; prototype keys are not tempos", () => {
  const cfg = defaultGaugeConfig(30, "fast") // T_budget 400 s → floored 240 s
  assert.equal(cfg.tauM, 150)
  assert.deepEqual(defaultGaugeConfig(60, "constructor" as never), defaultGaugeConfig(60, "normal"))
})
