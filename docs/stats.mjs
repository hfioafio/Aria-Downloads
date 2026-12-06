import { REPO, dailyChanges, downloadTotals, fetchPublicReleases, summarize } from './stats-data.mjs'

const historyRoot = `https://raw.githubusercontent.com/${REPO}/stats-data/`
const element = (id) => document.getElementById(id)
const numberFormat = new Intl.NumberFormat('fr-FR')
const formatNumber = (n) => Number.isSafeInteger(n) ? numberFormat.format(n) : '—'
const dateFormat = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium' })
const stampFormat = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium', timeStyle: 'short' })
const dateLabel = (day) => day ? dateFormat.format(new Date(`${day}T12:00:00Z`)) : '—'
const refreshButton = element('refresh')
let frame = null
let history = null
let pending = false

function node(tag, label, className) {
  const item = document.createElement(tag)
  if (label !== undefined) item.textContent = label
  if (className) item.className = className
  return item
}

function row(values) {
  const line = node('tr')
  const title = node('th', values[0])
  title.scope = 'row'
  line.append(title, ...values.slice(1).map((value) => node('td', value)))
  return line
}

function drawHistory() {
  if (!frame) return
  const days = Number(document.querySelector('input[name="period"]:checked').value)
  const changes = dailyChanges(history, frame, days)
  const maximum = Math.max(1, ...changes.map(({ installer }) => installer ?? 0))
  element('chart').replaceChildren(...changes.map(({ day, installer }, index) => {
    const column = node('div', undefined, 'chart-day')
    const track = node('div', undefined, 'bar-track')
    const bar = node('span', undefined, installer === null ? 'bar unknown' : installer === 0 ? 'bar zero' : 'bar')
    bar.style.setProperty('--share', (installer ?? 0) / maximum)
    column.title = `${dateLabel(day)} · ${installer === null ? 'Relevé incomplet' : `${formatNumber(installer)} DMG`}`
    track.append(bar)
    const showDay = days === 7 || index % 7 === 0 || index === changes.length - 1
    const label = node('small', showDay ? day.slice(-2) : '')
    column.append(track, label)
    return column
  }))
  element('daily').replaceChildren(...changes.slice().reverse().map(({ day, installer, install, activeDay }) => row([
    dateLabel(day), formatNumber(installer), formatNumber(install), formatNumber(activeDay)
  ])))
  const missing = changes.some(({ installer }) => installer === null)
  element('chart-caption').textContent = 'DMG d’installation des versions stables, heure de Paris.' +
    (missing ? ' Les pointillés indiquent des relevés incomplets.' : '')
}

function render() {
  for (const [id, value] of Object.entries({ ...downloadTotals(frame.rows), ...frame.adoption })) {
    if (element(id)) element(id).textContent = formatNumber(value)
  }
  element('releases').replaceChildren(...frame.rows.map((release) => row([
    release.tag + (release.pre ? ' · préversion' : ''), dateLabel(release.date),
    formatNumber(release.site.total), formatNumber(release.update.total), formatNumber(release.mixed.total)
  ])))
  drawHistory()
}

async function snapshot(name) {
  const response = await fetch(`${historyRoot}${name}.json`, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error(`Relevé GitHub HTTP ${response.status}`)
  return response.json()
}

function setStatus(label) {
  element('status').textContent = label
}

async function refresh() {
  if (pending) return
  pending = true
  refreshButton.setAttribute('aria-disabled', 'true')
  const historyRequest = snapshot('history').catch(() => null)
  try {
    let next
    let live = true
    try {
      next = summarize(await fetchPublicReleases(), new Date())
      if (next.rows.length === 0) throw new Error('Aucun DMG Aria dans le relevé')
    } catch {
      next = await snapshot('latest')
      live = false
      if (!Array.isArray(next.rows) || !next.rows.length || !Number.isFinite(Date.parse(next.at))) {
        throw new Error('Dernier relevé incomplet')
      }
    }
    const received = await historyRequest
    if (Array.isArray(received?.snapshots)) history = received
    if (!frame || Date.parse(next.at) >= Date.parse(frame.at)) frame = next
    render()
    const label = live ? 'Compteurs GitHub lus le ' : 'En direct indisponible · relevé du '
    setStatus(label + stampFormat.format(new Date(frame.at)))
  } catch {
    setStatus(frame ? `Lecture GitHub indisponible · relevé du ${stampFormat.format(new Date(frame.at))}` : 'Lecture GitHub indisponible. Réessayez dans quelques minutes.')
  } finally {
    pending = false
    refreshButton.removeAttribute('aria-disabled')
  }
}

refreshButton.addEventListener('click', refresh)
document.querySelector('.period').addEventListener('change', drawHistory)
refresh()
