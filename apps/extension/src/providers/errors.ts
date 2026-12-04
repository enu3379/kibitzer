export type ProviderResponseStage =
  | "http_json"
  | "envelope"
  | "content_json"
  | "schema"
  | "writer_empty"
  | "output_exhausted"

/**
 * A safe provider-response failure. Raw model output and credentials are
 * deliberately absent because these errors may reach extension diagnostics.
 */
export class ProviderResponseError extends Error {
  readonly stage: ProviderResponseStage

  constructor(stage: ProviderResponseStage, message: string) {
    super(message)
    this.name = "ProviderResponseError"
    this.stage = stage
  }
}

/** HTTP failure. `providerBody` is the provider's own error body, already sanitized by
 *  sanitizeProviderBody (keys masked, bounded) — UI shows it only behind "원문 보기". */
export class ProviderHttpError extends Error {
  readonly status: number
  readonly providerBody: string

  constructor(status: number, providerBody = "") {
    super(`provider HTTP request failed with status ${status}`)
    this.name = "ProviderHttpError"
    this.status = status
    this.providerBody = providerBody
  }
}

/** Our own abort timer fired. Passed as the AbortController reason, so a timeout is
 *  told apart from any other abort with certainty (no guessing from the error name). */
export class ProviderTimeoutError extends Error {
  readonly timeoutMs: number

  constructor(timeoutMs: number) {
    super(`provider did not respond within ${timeoutMs}ms`)
    this.name = "ProviderTimeoutError"
    this.timeoutMs = timeoutMs
  }
}

const PROVIDER_BODY_LIMIT = 1200
// Key shapes the supported providers issue (OpenAI/DeepSeek/Kimi/Anthropic/OpenRouter
// "sk-…", Google "AIza…"), plus any bearer token a gateway might echo back.
const KEY_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\bAIza[0-9A-Za-z_-]{10,}/g,
  /\bBearer\s+[^\s"',]+/gi,
]

/** Prepare a provider's error body for display behind "원문 보기": key-like strings and
 *  the exact keys we sent are masked, JSON is pretty-printed, and the result is bounded.
 *  The body is shown only on demand in the options page — never sent anywhere. */
export function sanitizeProviderBody(raw: string, sentKeys: readonly string[] = []): string {
  let text = raw.trim()
  if (!text) return ""
  try {
    text = JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    // Not JSON (HTML gateway page, plain text) — keep as-is.
  }
  for (const key of sentKeys) {
    if (key && key.length >= 6) text = text.split(key).join("••••")
  }
  for (const pattern of KEY_PATTERNS) text = text.replace(pattern, "••••")
  if (text.length > PROVIDER_BODY_LIMIT) {
    text = `${text.slice(0, PROVIDER_BODY_LIMIT)}\n… (${text.length}자 중 앞부분만 표시)`
  }
  return text
}

/** Read a failed response's body inside the caller's abort window. Never throws. */
export async function readErrorBody(response: Response, sentKeys: readonly string[]): Promise<string> {
  try {
    return sanitizeProviderBody(await response.text(), sentKeys)
  } catch {
    return ""
  }
}
