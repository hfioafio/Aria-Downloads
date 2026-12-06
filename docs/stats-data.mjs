export const REPO = 'hfioafio/Aria-Downloads'
export const adoptionKinds = ['install', 'update', 'active', 'active-day', 'owner-update', 'owner-download']
const buckets = ['site', 'update', 'mixed']
const paris = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' })

export function parisDay(date) {
  const parts = Object.fromEntries(paris.formatToParts(date).map(({ type, value }) => [type, value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

export async function fetchPublicReleases(repo = REPO, headers = {}, request = fetch) {
  const endpoint = `https://api.github.com/repos/${repo}/releases?per_page=100`
  const releases = []
  const ids = new Set()
  for (let page = 1; page <= 20; page++) {
    const response = await request(`${endpoint}&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', ...headers },
      cache: 'no-store',
      signal: AbortSignal.timeout(12000)
    })
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`)
    const batch = await response.json()
    if (!Array.isArray(batch) || batch.length > 100) throw new Error('Liste GitHub invalide')
    for (const release of batch) {
      if (!release.tag_name || ids.has(release.tag_name)) throw new Error('Liste GitHub incomplète ou dupliquée')
      ids.add(release.tag_name)
      if (!release.draft) releases.push(release)
    }
    if (batch.length < 100) return releases
  }
  throw new Error('Limite de pagination GitHub atteinte')
}

function count(asset) {
  if (!Number.isSafeInteger(asset.download_count) || asset.download_count < 0) {
    throw new Error(`Compteur invalide pour ${asset.name}`)
  }
  return asset.download_count
}

const bucket = () => ({ arm: 0, intel: 0, total: 0 })
const emptyDownloads = () => Object.fromEntries(buckets.map((name) => [name, bucket()]))

export function classify(release) {
  if (release.draft || release.tag_name === 'adoption-counter') return null
  const assets = (release.assets || []).filter(({ name }) => /^Aria-(?:Installer-)?[^/]+-(?:Apple-Silicon|arm64|Intel|x64|x86_64)\.dmg$/i.test(name))
  if (!assets.length) return null
  const row = {
    tag: release.tag_name,
    date: String(release.published_at || '').slice(0, 10),
    pre: release.prerelease === true || /^v?\d+\.\d+\.\d+-/.test(release.tag_name),
    ...emptyDownloads()
  }
  const hasInstaller = assets.some(({ name }) => /^Aria-Installer-/i.test(name))
  for (const asset of assets) {
    const kind = !hasInstaller ? 'mixed' : /^Aria-Installer-/i.test(asset.name) ? 'site' : 'update'
    const arch = /-(Apple-Silicon|arm64)\.dmg$/i.test(asset.name) ? 'arm' : 'intel'
    const value = count(asset)
    row[kind][arch] += value
    row[kind].total += value
  }
  return row
}

export function summarize(releases, now) {
  const rows = releases.map(classify).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date))
  const downloads = emptyDownloads()
  for (const row of rows) {
    for (const kind of buckets) {
      for (const field of ['arm', 'intel', 'total']) downloads[kind][field] += row[kind][field]
    }
  }
  const counter = releases.find((release) => !release.draft && release.tag_name === 'adoption-counter')
  const adoption = Object.fromEntries(adoptionKinds.map((kind) => {
    const asset = counter?.assets?.find(({ name }) => name === `${kind}.txt`)
    return [kind, asset ? count(asset) : null]
  }))
  const latest = rows.find((row) => !row.pre)
  return {
    at: now.toISOString(), day: parisDay(now), downloads, stableInstaller: downloadTotals(rows).installer, adoption, rows,
    latest: latest ? { tag: latest.tag, ...Object.fromEntries(buckets.map((kind) => [kind, latest[kind].total])) } : null
  }
}

export function downloadTotals(rows) {
  const totals = { installer: 0, arm: 0, intel: 0, updates: 0, historical: 0, preview: 0 }
  for (const row of rows) {
    if (row.pre) {
      totals.preview += row.site.total + row.update.total + row.mixed.total
    } else {
      totals.installer += row.site.total
      totals.arm += row.site.arm
      totals.intel += row.site.intel
      totals.updates += row.update.total
      totals.historical += row.mixed.total
    }
  }
  return totals
}

const dayFormat = /^\d{4}-\d{2}-\d{2}$/
const deltaKeys = ['installer', 'install', 'activeDay']

export function dailyChanges(history, current, days) {
  const byDay = new Map()
  const snapshots = [...(history?.snapshots || []), current].filter((entry) =>
    entry && dayFormat.test(entry.day) && Number.isFinite(Date.parse(entry.at))
  ).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  for (const entry of snapshots) {
    if (Date.parse(entry.at) > Date.parse(current.at) || entry.day > current.day) continue
    byDay.set(entry.day, {
      installer: entry.stableInstaller ?? entry.downloads?.site?.total,
      install: entry.adoption?.install,
      activeDay: entry.adoption?.['active-day']
    })
  }
  const currentTime = Date.parse(`${current.day}T12:00:00Z`)
  const dayAt = (offset) => new Date(currentTime + offset * 86400000).toISOString().slice(0, 10)
  return Array.from({ length: days }, (_, i) => {
    const offset = i + 1 - days
    const day = dayAt(offset)
    const before = byDay.get(dayAt(offset - 1))
    const after = byDay.get(day)
    return { day, ...Object.fromEntries(deltaKeys.map((key) => {
      const a = before?.[key], b = after?.[key]
      return [key, Number.isSafeInteger(a) && Number.isSafeInteger(b) && b >= a ? b - a : null]
    })) }
  })
}
