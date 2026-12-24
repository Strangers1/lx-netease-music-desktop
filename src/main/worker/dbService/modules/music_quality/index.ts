import { getDB } from '../../db'

const createQueryStatement = () => {
  return getDB().prepare<[string]>(`
    SELECT "types"
    FROM "main"."music_quality_cache"
    WHERE "id"=?
  `)
}

const createInsertStatement = () => {
  return getDB().prepare<[string, string, number]>(`
    INSERT OR REPLACE INTO "main"."music_quality_cache" ("id", "types", "updatedAt")
    VALUES (?, ?, ?)
  `)
}

export const getMusicQualityCache = (ids: string[]): Record<string, LX.Music.MusicQualityType[]> => {
  const result: Record<string, LX.Music.MusicQualityType[]> = {}
  const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)))
  if (!uniqueIds.length) return result
  const statement = createQueryStatement()
  for (const id of uniqueIds) {
    const row = statement.get(id) as { types: string } | undefined
    if (!row?.types) continue
    try {
      const types = JSON.parse(row.types)
      if (Array.isArray(types) && types.length) result[id] = types
    } catch (err) {
      console.debug('parse music quality cache failed:', id, err)
    }
  }
  return result
}

export const saveMusicQualityCache = (id: string, types: LX.Music.MusicQualityType[]) => {
  if (!id || !Array.isArray(types) || !types.length) return
  createInsertStatement().run(id, JSON.stringify(types), Date.now())
}

export const clearMusicQualityCache = () => {
  getDB().prepare<[]>('DELETE FROM "main"."music_quality_cache"').run()
}

export const musicQualityCacheCount = () => {
  const row = getDB().prepare<[]>('SELECT COUNT(*) as count FROM "main"."music_quality_cache"').get() as { count: number }
  return row?.count ?? 0
}
