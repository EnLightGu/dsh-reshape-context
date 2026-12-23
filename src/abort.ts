/** One timeout-scoped operation signal derived from the caller's signal. */

export interface Deadline {
  readonly signal: AbortSignal
  timedOut(): boolean
  dispose(): void
}

export function createDeadline(parent: AbortSignal | undefined, timeoutMs: number): Deadline {
  const controller = new AbortController()
  let expired = false
  const forward = (): void => {
    controller.abort(parent?.reason)
  }
  if (parent !== undefined) {
    if (parent.aborted) controller.abort(parent.reason)
    else parent.addEventListener('abort', forward, { once: true })
  }
  const timer = setTimeout(() => {
    expired = true
    controller.abort(new Error('reshape-context: checkpoint attempt timed out'))
  }, timeoutMs)
  timer.unref?.()

  return {
    signal: controller.signal,
    timedOut: () => expired,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', forward)
    },
  }
}
