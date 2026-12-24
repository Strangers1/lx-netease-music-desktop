interface MemoryCacheEntry {
  clear: () => void
  getSize?: () => number
}

const caches = new Map<string, MemoryCacheEntry>()

export const registerMemoryCache = (name: string, entry: MemoryCacheEntry) => {
  caches.set(name, entry)
}

export const clearMemoryCache = (name: string) => {
  try {
    caches.get(name)?.clear()
  } catch (err) {
    console.debug('clear memory cache failed:', name, err)
  }
}

export const clearMemoryCaches = () => {
  for (const [name, entry] of caches) {
    try {
      entry.clear()
    } catch (err) {
      console.debug('clear memory cache failed:', name, err)
    }
  }
}

export const getMemoryCacheCount = () => {
  let count = 0
  for (const entry of caches.values()) {
    try {
      count += entry.getSize?.() ?? 0
    } catch {}
  }
  return count
}
