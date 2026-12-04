// Saving the two log exports (kibitzer-events.jsonl, kibitzer-debug.log) as files.
//
// The options page saves them itself — a Blob plus <a download="…"> — instead of asking the
// worker for chrome.downloads.download(data: URL). Chrome drops download()'s `filename` on
// the Save-As path ("ask where to save each file") and rebuilds the name from the data:
// URL, which left an extension-less "다운로드" file. The `download` attribute is the
// suggested name on both the silent and the Save-As path.
//
// There is deliberately no chrome.downloads.onDeterminingFilename listener: an always-on
// listener takes part in naming *every* download, and its pass-through suggest() was
// treated as a '' suggestion that overrode other extensions' filenames.

export const EVENTS_FILENAME = "kibitzer-events.jsonl"
export const DEBUG_LOG_FILENAME = "kibitzer-debug.log"

/** Blob type for exports: anything more specific makes Chrome swap our extension for the
 *  type's preferred one (.log → .txt, .jsonl → .customization on Windows). */
export const EXPORT_MIME = "application/octet-stream"

/** Save text as a file from an extension page (needs a DOM; not for the service worker). */
export function saveTextFile(text: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: EXPORT_MIME }))
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.style.display = "none"
  document.body.appendChild(link)
  link.click()
  link.remove()
  // Revoke later: the download reads the blob asynchronously after click().
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
