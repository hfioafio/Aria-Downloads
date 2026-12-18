import { STATS_ARCHIVE_ROOT, normalizeDiscussionSnapshot, fetchDiscussionSnapshot, normalizeFrame, compatible, fetchPublicReleases, summarize, dailyChanges } from './stats-data.mjs'

const seed = null
const $ = id => document.getElementById(id)
const put = (id, value) => { $(id).textContent = value }
const number = n => Number.isSafeInteger(n) && n >= 0 ? n.toLocaleString('fr-FR') : '—'
const stamp = (date, time = false) => new Date(date).toLocaleString('fr-FR', {
  timeZone: 'Europe/Paris', year: 'numeric', month: 'short', day: 'numeric',
  ...(time ? {hour: '2-digit', minute: '2-digit'} : {})
})
const dayLabel = day => new Date(day + 'T12:00Z').toLocaleDateString('fr-FR', { timeZone:'Europe/Paris', day:'numeric', month:'short' })
const cacheKey = 'aria-external-signals-v2'
const discussionCacheKey = 'aria-github-discussion-v1'
let frame = normalizeFrame(seed?.frame)
let discussion = normalizeDiscussionSnapshot(seed?.discussion)
let historyRows = []
let period = 7
let entries = []
let pending = false

function el(tag, label, cls) {
  const node = document.createElement(tag)
  if (label !== undefined) node.textContent = label
  if (cls) node.className = cls
  return node
}
function link(text, href) {
  const a = el('a', text + ' ↗')
  if (URL.canParse(href) && new URL(href).protocol === 'https:') a.href = href
  a.rel = 'noopener noreferrer'
  return a
}
const paths = [
  'M12 16a4 4 0 0 0 4-4V6a4 4 0 0 0-8 0v6a4 4 0 0 0 4 4ZM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3',
  'M4 16v4h16v-4M12 3v12m-5-5 5 5 5-5',
  'M4 5h16v16H4ZM4 10h16M8 3v4m8-4v4m-8 8 3 3 5-5',
  'M4 4h16v12H9l-5 4ZM8 9h8m-8 3h5'
]
function card(title, n, detail, i) {
  const item = el('article', undefined, 'card')
  const head = el('div', undefined, 'line')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('class','badge')
  svg.setAttribute('aria-hidden','true')
  path.setAttribute('d',paths[i])
  svg.append(path)
  head.append(el('h3',title), svg)
  item.append(head,el('strong',number(n)),el('small',detail))
  return item
}
function overview() {
  const a = frame?.signals || {}
  const active = ['first-use','external-day','external-week','active-5','active-25'].some(k => a[k] > 0)
  const introduced = compatible(frame?.version)
  put('answer', !frame ? 'Mesure de l’audience' : active ? 'Des dictées ont été signalées' :
    a['external-install'] > 0 ? 'Aria a été ouverte sur de nouveaux profils' :
    'Aucun usage extérieur confirmé')
  put('coverage', !frame ? 'Aucun relevé fiable pour le moment.' :
    introduced === false ? 'La version publique ' + frame.version + ' ne mesure pas encore ces usages. Le nombre réel d’utilisateurs reste inconnu.' :
      'Seuls les profils qui participent à la mesure sont visibles. Une même personne peut avoir plusieurs profils.')
  put('asof',frame ? 'Relevé du ' + stamp(frame.at,true) : '')
  const signals = [
    card('Premières dictées',a['first-use'],'Une seule fois par profil',0),
    card('Installations',a['external-install'],'Première ouverture sur un profil neuf',1),
    card('Jours actifs',a['external-day'],'Un jour par profil ayant dicté',2)
  ]
  if (seed) signals.push(card('Avis indépendants',seed.reviews,'Trouvés au ' + stamp(seed.reviewed),3))
  else signals.push(card('Semaines actives',a['external-week'],'Un signal par profil et par semaine',3))
  $('cards').replaceChildren(...signals)
  const levels = [['external-week','1 dictée ou plus'],['active-5','5 dictées ou plus'],['active-25','25 dictées ou plus']]
  const peak = Math.max(1,...levels.map(([key]) => a[key] || 0))
  $('levels').replaceChildren(...levels.map(([key,title]) => {
    const row = el('div',undefined,'level')
    const line = el('div',undefined,'line')
    line.append(el('span',title), el('strong',number(a[key])))
    const track = el('div',undefined,'track')
    const fill = el('i')
    fill.style.width = 100 * (a[key] || 0) / peak + '%'
    track.append(fill)
    row.append(line,track)
    return row
  }))
  draw()
}
function draw() {
  if (!frame) {
    put('empty-label','Aucun relevé disponible')
    put('empty-note','La connexion à GitHub est nécessaire au premier relevé.')
    $('csv').disabled = true
    return
  }
  const key = $('measure').value
  entries = dailyChanges(historyRows,frame,period)
  const covered = compatible(frame.version) !== false || Object.values(frame.signals).some(n => n > 0)
  if (!covered) for (const row of entries) for (const k of Object.keys(frame.signals)) row[k] = null
  const known = entries.filter(row => row[key] !== null)
  const max = Math.max(1,...known.map(row => row[key]))
  $('empty').hidden = known.length > 0
  put('empty-label', covered ? 'Pas encore de comparaison' : 'Suivi en attente')
  put('empty-note', covered ? 'Deux jours consécutifs de relevés sont nécessaires.' : 'Le graphique commencera avec la première version publique compatible.')
  put('range',dayLabel(entries[0].day) + ' – ' + dayLabel(frame.day))
  put('chart-note', known.length ? known.length + ' jour' + (known.length === 1 ? '' : 's') + ' renseigné' + (known.length === 1 ? '' : 's') + ' sur ' + period : 'Aucune journée mesurable')
  $('chart').replaceChildren(...entries.map((row,i) => {
    const col = el('div',undefined,'column')
    const n = row[key]
    const bar = el('i',undefined,n === null ? 'gap' : n === 0 ? 'zero' : '')
    if (n > 0) bar.style.setProperty('--h', (85 * n / max) + '%')
    if (n !== null && period === 7) bar.append(el('b',number(n)))
    const label = period === 7 || [0,7,14,21,29].includes(i) ? row.day.slice(8) : ''
    col.title = dayLabel(row.day) + ' · ' + (n === null ? 'Sans mesure' : number(n))
    if (known.length) col.append(bar)
    else col.append(el('span'))
    col.append(el('span',label))
    return col
  }))
  $('daily').replaceChildren(...entries.slice().reverse().map(row => {
    const tr = el('tr')
    const title = el('th',dayLabel(row.day))
    title.scope = 'row'
    tr.append(title,...['external-install','first-use','external-day'].map(k => el('td',number(row[k]))))
    return tr
  }))
  $('csv').disabled = false
}
function reviews() {
  if (!seed) return
  $('review-date').hidden = $('directory-feedback').hidden = false
  put('review-date','Relevé du ' + stamp(seed.reviewed))
  const v = seed.videos
  const channels = [
    ['YouTube', v.ytURL, v.ytComments, 'Commentaires extérieurs sur les vidéos examinées'],
    ['TikTok', v.ttURL, v.ttComments, 'Commentaires sur ' + number(v.ttChecked) + ' vidéos examinées'],
    ['Annuaires', '#threads', seed.threads.reduce((n,t) => n + t.others,0), 'Réponses extérieures aux propositions']
  ]
  $('response').append(...channels.map(([title,url,value,detail]) => {
    const node = el('div')
    const a = link(title,url)
    if (url === '#threads') a.href = url
    node.append(a,el('strong',number(value)),el('small',detail))
    return node
  }))
  $('threads').replaceChildren(...seed.threads.map(t => {
    const row = el('div',undefined,'thread')
    row.append(link(t.name,t.url),el('span',t.status),el('small',number(t.others)+' réponse'+(t.others>1?'s':'')))
    return row
  }))
}
function mergeDiscussion(raw) {
  const recent = normalizeDiscussionSnapshot(raw)
  if (recent && (!discussion || discussion.at < recent.at)) discussion = recent
}
function showDiscussion(status) {
  put('github-response-count', number(discussion?.count))
  if (!discussion) {
    put('github-response-date', status === 'error' ? 'Relevé indisponible' : 'Relevé en attente')
    return
  }
  const stale = Date.now() - Date.parse(discussion.at) > 3 * 3600000
  const label = status !== 'online' ? 'Copie du' : stale ? 'Dernier relevé disponible du' : 'Relevé du'
  put('github-response-date', label + ' ' + stamp(discussion.at,true))
}
async function refreshDiscussion() {
  try {
    const snapshot = await fetchDiscussionSnapshot()
    mergeDiscussion(snapshot)
    if (discussion) {
      try { localStorage.setItem(discussionCacheKey,JSON.stringify(discussion)) } catch {}
    }
    showDiscussion(snapshot ? 'online' : 'waiting')
  } catch {
    showDiscussion('error')
  }
}
function merge(rows) {
  const latest = new Map()
  for (const raw of [...historyRows,...rows]) {
    const row = normalizeFrame(raw)
    if (!row) continue
    const old = latest.get(row.day)
    if (!old || old.at < row.at) latest.set(row.day,row)
  }
  historyRows = [...latest.values()].sort((a,b) => a.at.localeCompare(b.at)).slice(-92)
  frame = historyRows.at(-1) || frame
}
async function archive(file) {
  const res = await fetch(STATS_ARCHIVE_ROOT + file, {credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(9000)})
  if (!res.ok) throw Error()
  return res.json()
}
async function refresh() {
  if (pending) return
  pending = $('refresh').disabled = true
  put('status','Actualisation…')
  const feedback = refreshDiscussion()
  const past = archive('history.json').catch(() => null)
  let live = false
  try {
    try {
      const current = summarize(await fetchPublicReleases())
      merge([current])
      live = true
    } catch {
      const saved = await archive('latest.json').catch(() => null)
      if (saved) merge([saved])
    }
    const rows = (await past)?.snapshots
    if (Array.isArray(rows)) merge(rows)
    try { localStorage.setItem(cacheKey,JSON.stringify(historyRows)) } catch {}
    overview()
    put('status',live ? 'Données GitHub actualisées' : frame ? 'Direct indisponible · relevé conservé' : 'GitHub indisponible')
  } finally {
    await feedback
    pending = $('refresh').disabled = false
  }
}
$('refresh').onclick = refresh
$('measure').onchange = draw
for (const b of document.querySelectorAll('[data-days]')) b.onclick = () => {
  period = Number(b.dataset.days)
  for (const btn of document.querySelectorAll('[data-days]')) btn.setAttribute('aria-pressed',String(btn === b))
  draw()
}
$('csv').onclick = () => {
  const rows = entries.map(r => [r.day,r['external-install'],r['first-use'],r['external-day']].join(';'))
  const blob = new Blob(['\ufeffJour;Installations;Premières dictées;Profils actifs\r\n'+rows.join('\r\n')], {type:'text/csv;charset=utf-8'})
  const a = el('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'Aria-audience-'+period+'j.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href),1000)
}
try {
  localStorage.removeItem('aria-audience-public-v1')
  const old = JSON.parse(localStorage.getItem(cacheKey))
  if (Array.isArray(old)) merge(old)
} catch {}
try { mergeDiscussion(JSON.parse(localStorage.getItem(discussionCacheKey))) } catch {}
if (seed?.frame) merge([seed.frame])
reviews()
showDiscussion('waiting')
overview()
refresh()
setInterval(() => { if (!document.hidden) refresh() },3600000)
