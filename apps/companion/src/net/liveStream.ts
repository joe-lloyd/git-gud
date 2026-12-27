export interface StreamHandlers { onOpen(): void; onClose(): void }
export interface LiveStream { start(): void; stop(): void }

/**
 * Holds one event stream open: a dropped stream is opened again after
 * `retryMs`, and `stop` ends it for good, including a retry still waiting and
 * any late callback from the stream it closed.
 */
export function liveStream(connect: (h: StreamHandlers) => () => void, handlers: StreamHandlers, retryMs = 5_000): LiveStream {
  let close: (() => void) | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let current = 0
  const start = () => {
    if (close || retry) return
    const mine = ++current
    close = connect({
      onOpen: () => { if (mine === current) handlers.onOpen() },
      onClose: () => {
        if (mine !== current) return
        close = null
        retry = setTimeout(() => { retry = undefined; start() }, retryMs)
        handlers.onClose()
      },
    })
  }
  const stop = () => {
    current++
    clearTimeout(retry)
    retry = undefined
    close?.()
    close = null
  }
  return { start, stop }
}
