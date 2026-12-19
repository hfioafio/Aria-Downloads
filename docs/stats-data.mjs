// Only clean, application-originated counters may enter an audience snapshot. Neither
// file traffic, legacy openings nor any maintainer counter participates, even by subtraction.
export const REPO = 'hfioafio/Aria-Downloads'
export const DISCUSSION_URL = 'https://github.com/' + REPO + '/discussions/2'
export const STATS_ARCHIVE_ROOT = 'https://raw.githubusercontent.com/' + REPO + '/stats-data/'
export const EVENTS = ['external-install', 'first-use', 'external-day', 'external-week', 'active-5', 'active-25', 'external-update']
const paris = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' })
export function parisDay(date) {
  const part = Object.fromEntries(paris.formatToParts(date).map(({ type, value }) => [type, value]))
  return [part.year, part.month, part.day].join('-')
}
export function normalizeFrame(raw) {
  if (raw?.schema !== 2 || !raw?.signals || typeof raw.at !== 'string' || !Number.isFinite(Date.parse(raw.at))) return null
  const at = new Date(raw.at)
  if (at.getTime() > Date.now() + 300000) return null
  const signals = {}
  for (const key of EVENTS) {
    const n = raw.signals[key]
    signals[key] = Number.isSafeInteger(n) && n >= 0 ? n : null
  }
  if (Object.values(signals).every(n => n === null)) return null
  const version = /^v\d+\.\d+\.\d+$/.test(raw.version) ? raw.version : null
  return { schema: 2, at: at.toISOString(), day: parisDay(at), version, signals }
}
export function normalizeDiscussionSnapshot(raw) {
  if (raw?.url !== DISCUSSION_URL || !Number.isSafeInteger(raw.count) || raw.count < 0 ||
      typeof raw.at !== 'string') return null
  const timestamp = Date.parse(raw.at)
  if (!Number.isFinite(timestamp) || timestamp > Date.now() + 300000) return null
  return { count: raw.count, at: new Date(timestamp).toISOString(), url: DISCUSSION_URL }
}
export async function fetchDiscussionSnapshot(request = fetch) {
  const response = await request(STATS_ARCHIVE_ROOT + 'discussion.json', {
    credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(9000)
  })
  if (response.status === 404) return null
  if (!response.ok) throw Error('Relevé de la discussion indisponible')
  const snapshot = normalizeDiscussionSnapshot(await response.json())
  if (!snapshot) throw Error('Relevé de la discussion invalide')
  return snapshot
}
export function summarize(releases, now = new Date()) {
  const source = releases.filter(r => !r.draft && r.tag_name === 'adoption-counter')
  if (source.length !== 1 || !Array.isArray(source[0].assets)) throw Error('Source de mesure absente ou ambiguë')
  const signals = {}
  for (const key of EVENTS) {
    const items = source[0].assets.filter(a => a.name === key + '.txt' && (!a.state || a.state === 'uploaded'))
    signals[key] = items.length === 1 ? items[0].download_count : null
  }
  const version = releases.filter(r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name) &&
    r.assets?.some(a => /^Aria-.*\.dmg$/.test(a.name)))
    .sort((a,b) => b.tag_name.localeCompare(a.tag_name, 'en', {numeric:true}))[0]?.tag_name
  const frame = normalizeFrame({schema:2, at:now.toISOString(), signals, version})
  if (!frame) throw Error('Relevé inexploitable')
  return frame
}
export function compatible(version) {
  if (!version) return null
  const [major,minor,patch] = version.slice(1).split('.').map(Number)
  return major > 2 || (major === 2 && (minor > 67 || (minor === 67 && patch >= 1)))
}
export function usageTotals(frame) {
  const covered = compatible(frame?.version) === true
  const totals = {}
  for (const key of EVENTS) {
    const value = frame?.signals[key]
    totals[key] = covered || value > 0 ? value ?? null : null
  }
  return totals
}
export async function fetchPublicReleases(repo = REPO, headers = {}, request = fetch) {
  const ids = new Set()
  const result = []
  for (let page = 1; page <= 20; page++) {
    const response = await request(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', ...headers }, credentials: 'omit',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000)
    })
    if (!response.ok) throw Error('GitHub HTTP ' + response.status)
    const batch = await response.json()
    if (!Array.isArray(batch) || batch.length > 100) throw Error('Liste incomplète')
    for (const r of batch) {
      if (!r?.tag_name || ids.has(r.tag_name)) throw Error('Version ambiguë')
      ids.add(r.tag_name)
      if (!r.draft) result.push(r)
    }
    if (batch.length < 100) return result
  }
  throw Error('Pagination incomplète')
}
// A point is the difference between the last available snapshots of two consecutive
// Paris days. A positive change is evidence even on the first covered day.
// Equal counts only measure zero activity if both snapshots are covered.
export function dailyChanges(history, current, days) {
  const sorted = [...(Array.isArray(history) ? history : []), current].map(normalizeFrame)
    .filter(f => f && Date.parse(f.at) <= Date.parse(current.at)).sort((a,b) => a.at.localeCompare(b.at))
  const byDay = new Map(sorted.map(s => [s.day, s]))
  const base = Date.parse(current.day + 'T12:00:00Z')
  const dayFor = i => new Date(base - i * 86400000).toISOString().slice(0,10)
  return Array.from({length: days}, (_,i) => {
    const day = dayFor(days - 1 - i)
    const a = byDay.get(dayFor(days - i)), b = byDay.get(day)
    const covered = compatible(a?.version) === true && compatible(b?.version) === true
    const row = {day}
    for (const key of EVENTS) {
      const before = a?.signals[key], after = b?.signals[key]
      const change = before == null || after == null ? null : after - before
      row[key] = change > 0 || (change === 0 && covered) ? change : null
    }
    return row
  })
}
