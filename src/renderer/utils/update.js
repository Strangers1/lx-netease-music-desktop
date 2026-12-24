import { compareVer } from '@common/utils'
import { httpGet } from './request'

const releaseOwner = 'Strangers1'
const releaseRepo = 'lx-netease-music-desktop'
const releasesApiUrl = `https://api.github.com/repos/${releaseOwner}/${releaseRepo}/releases?per_page=30`
const REQUEST_TIMEOUT = 8000

const normalizeReleaseVersion = (tag) => {
  if (!tag) return ''
  const versionTag = String(tag).trim().replace(/^v/i, '')
  const lxMatch = /^LX-N-plus[-.](\d{8})[-.](\d+)$/i.exec(versionTag)
  if (lxMatch) return `4.0.0-LX-N-plus.${lxMatch[1]}.${lxMatch[2]}`
  return versionTag
}

const request = async(url) => {
  return new Promise((resolve, reject) => {
    httpGet(url, {
      timeout: REQUEST_TIMEOUT,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'lx-music-desktop-netease',
      },
    }, (err, resp, body) => {
      if (err) {
        reject(err)
        return
      }
      if (!resp || resp.statusCode != 200) {
        reject(new Error(resp?.statusMessage || `GitHub API ${resp?.statusCode ?? 'error'}`))
        return
      }
      if (!Array.isArray(body)) {
        reject(new Error('GitHub releases response is invalid'))
        return
      }
      resolve(body)
    })
  })
}

export const getVersionInfo = async() => {
  const releases = await request(releasesApiUrl)
  const list = releases
    .filter(release => release && !release.draft && !release.prerelease && release.tag_name)
    .map(release => ({
      version: normalizeReleaseVersion(release.tag_name),
      desc: String(release.body || release.name || '').trim(),
    }))
    .filter(item => item.version)
  if (!list.length) throw new Error('No published releases')
  list.sort((a, b) => compareVer(b.version, a.version))
  const [latest, ...history] = list
  return {
    version: latest.version,
    desc: latest.desc,
    history,
  }
}
