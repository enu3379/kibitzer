// Shared HTTP plumbing for the OpenAI-format and Claude wire adapters: key-pool
// rotation on auth/limit statuses, an abort window that covers the body read, and
// judge-content parsing with the output-budget escalation. Mirrors the behaviour
// ollamaChat.ts established (that file keeps its own copy — it predates this module
// and is covered by its own tests).

import {
  ProviderHttpError,
  ProviderResponseError,
  ProviderTimeoutError,
  readErrorBody,
} from "./errors.ts"
import { readProviderJson } from "./responseDebug.ts"

// 402: the key's account is out of credit/plan — another key may belong to an account that is not.
const RETRYABLE_KEY_STATUSES = new Set([401, 402, 403, 429])
// "Overloaded"/gateway hiccups (Gemini answers 503 UNAVAILABLE under load) usually clear
// within a second — one same-key retry per call, never for a timeout.
export const TRANSIENT_SERVER_STATUSES = new Set([500, 502, 503, 504])
export const TRANSIENT_RETRY_DELAY_MS = 1200

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface RotatingPostOptions {
  url: string
  body: Record<string, unknown>
  debugContext: string
  keys: readonly string[]
  headersFor: (key: string) => Record<string, string>
  timeoutMs: number
  fetchFn: typeof fetch
  /** Test hook — delay before the single transient-5xx retry. */
  retryDelayMs?: number
}

/** POST the body once per key (in rotation order) until a key is not rejected with
 *  401/403/429. The abort timer covers the body read — a server that sends headers
 *  then stalls the body must not hang the serialized judge pipeline. */
export async function postJsonRotating(
  options: RotatingPostOptions,
): Promise<Record<string, unknown>> {
  const keys = options.keys.filter(Boolean)
  if (keys.length === 0) throw new ProviderHttpError(401)
  let lastStatus: number | null = null
  let retriedTransient = false
  for (let index = 0; index < keys.length; index += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(new ProviderTimeoutError(options.timeoutMs)),
      options.timeoutMs,
    )
    try {
      const response = await options.fetchFn(options.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...options.headersFor(keys[index]) },
        body: JSON.stringify(options.body),
        signal: controller.signal,
      })
      lastStatus = response.status
      if (RETRYABLE_KEY_STATUSES.has(response.status) && index + 1 < keys.length) {
        continue
      }
      if (TRANSIENT_SERVER_STATUSES.has(response.status) && !retriedTransient) {
        retriedTransient = true
        clearTimeout(timeout)
        await sleep(options.retryDelayMs ?? TRANSIENT_RETRY_DELAY_MS)
        index -= 1
        continue
      }
      if (!response.ok) {
        throw new ProviderHttpError(response.status, await readErrorBody(response, keys))
      }
      return await readProviderJson(response, options.debugContext)
    } finally {
      clearTimeout(timeout)
    }
  }
  throw new ProviderHttpError(lastStatus ?? 500)
}

/** Run the JSON-verdict parser; when the output budget was exhausted, surface parse
 *  failures as output_exhausted so callers can tell truncation from a bad verdict. */
export function parseJudgeContent<T>(
  content: string,
  exhausted: boolean,
  parser: (content: string) => T,
): T {
  try {
    return parser(content)
  } catch (error) {
    if (
      exhausted
      && error instanceof ProviderResponseError
      && (error.stage === "content_json" || error.stage === "schema")
    ) {
      throw new ProviderResponseError(
        "output_exhausted",
        "judge response exhausted output budget",
      )
    }
    throw error
  }
}

/** Rotate the pool start so a key exhausted by the previous call is not always hit first. */
export function rotated(keys: readonly string[], rotation: number): string[] {
  const pool = keys.filter(Boolean)
  if (pool.length <= 1) return [...pool]
  const start = rotation % pool.length
  return [...pool.slice(start), ...pool.slice(0, start)]
}
