/**
 * Read-transform-write against a versioned document, retrying once when the
 * write is refused because the document moved underneath.
 *
 * The case it exists for: the Host executes a background operation (no panel
 * open) by reading the scene, applying the operation and writing it back. A
 * panel that woke up, or an editor outside DSH, can change the same file
 * between the read and the write. Rather than overwrite that change, the write
 * is revision-checked and the whole read-transform-write runs again on the
 * fresh document, so both edits survive.
 *
 * @module dsh-excalidraw-canvas/host/guarded-write
 */

/**
 * Commit one transformation, retrying on a revision conflict.
 * @param options - the collaborators this commit runs against.
 * @param options.read - reads the current document, including its revision.
 * @param options.build - turns a document into `{ scene, detail }`.
 * @param options.write - writes a scene, refusing when the revision moved; a
 * refusal must reject with `error.status === 409`.
 * @param options.attempts - total passes, 1 disables the retry; defaults to 2.
 * @returns `{ ok: true, detail, attempts }` or `{ ok: false, error, attempts }`.
 */
export async function commitWithRetry({ read, build, write, attempts = 2 }) {
  const total = Number.isInteger(attempts) && attempts > 0 ? attempts : 1
  let lastError
  for (let attempt = 1; attempt <= total; attempt += 1) {
    const current = await read()
    const next = await build(current)
    try {
      await write(next.scene, current.rev)
      return { ok: true, detail: next.detail, attempts: attempt }
    } catch (error) {
      lastError = error
      // 409 is "the document changed": only that reason is worth reading again.
      if (error?.status !== 409 || attempt === total) break
    }
  }
  return { ok: false, error: lastError, attempts: total }
}
