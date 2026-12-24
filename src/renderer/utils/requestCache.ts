export const REQUEST_CACHE_TTL = 8 * 60_000

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

export const createTtlCache = <T>(ttlMs = REQUEST_CACHE_TTL, maxEntries = 100) => {
  const cache = new Map<string, CacheEntry<T>>()
  const prune = () => {
    const now = Date.now()
    for (const [key, entry] of cache) {
      if (now >= entry.expiresAt) cache.delete(key)
    }
    while (cache.size > maxEntries) {
      const firstKey = cache.keys().next().value
      if (firstKey == null) break
      cache.delete(firstKey)
    }
  }
  return {
    get(key: string): T | undefined {
      const entry = cache.get(key)
      if (!entry) return undefined
      if (Date.now() >= entry.expiresAt) {
        cache.delete(key)
        return undefined
      }
      return entry.value
    },
    set(key: string, value: T) {
      if (cache.size >= maxEntries) prune()
      cache.set(key, { value, expiresAt: Date.now() + ttlMs })
    },
    delete(key: string) {
      cache.delete(key)
    },
    deleteByPrefix(prefix: string) {
      for (const key of cache.keys()) {
        if (key.startsWith(prefix)) cache.delete(key)
      }
    },
    clear() {
      cache.clear()
    },
    get size() {
      return cache.size
    },
  }
}

export const createCancelError = () => new Error('cancelRequest')

export const isCancelError = (err: any): boolean => {
  return err?.message == 'cancelRequest' || err?.name == 'AbortError'
}

// eslint-disable-next-line @typescript-eslint/promise-function-async
export const raceWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) {
    onAbort?.()
    promise.catch(() => {})
    return Promise.reject(createCancelError())
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      onAbort?.()
      reject(createCancelError())
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(value => {
      signal.removeEventListener('abort', handleAbort)
      if (signal.aborted) {
        reject(createCancelError())
        return
      }
      resolve(value)
    }, err => {
      signal.removeEventListener('abort', handleAbort)
      reject(err)
    })
  })
}
