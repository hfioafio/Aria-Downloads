// Relevé des compteurs publics d'Aria pour docs/stats.html.
//   node tools/adoption_stats.mjs <history.json> <latest.json>
// Source : métadonnées publiques des versions GitHub de ce dépôt (nombre de téléchargements par
// fichier). Aucun identifiant, aucune donnée personnelle. Un instantané n'est ajouté que si un
// compteur a changé, ou au premier relevé d'un jour de Paris, pour que l'historique reste court.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import { REPO as defaultRepo, fetchPublicReleases, summarize } from '../docs/stats-data.mjs'

const REPO = process.env.GITHUB_REPOSITORY || defaultRepo
const [historyPath, latestPath] = process.argv.slice(2)
if (!historyPath || !latestPath) {
  console.error('usage: node tools/adoption_stats.mjs <history.json> <latest.json>')
  process.exit(2)
}

function signature(snapshot) {
  return JSON.stringify([snapshot.downloads, snapshot.stableInstaller, snapshot.adoption, snapshot.latest])
}

function readHistory(path) {
  if (!existsSync(path)) return { schema: 1, repo: REPO, snapshots: [] }
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(data.snapshots)) throw new Error('historique illisible')
  return data
}

const now = new Date()
// STATS_RELEASES_FILE : liste de versions déjà téléchargée (contrôle local, sans réseau).
const source = process.env.STATS_RELEASES_FILE
  ? JSON.parse(readFileSync(process.env.STATS_RELEASES_FILE, 'utf8'))
  : await fetchPublicReleases(REPO, process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {})
const summary = summarize(source, now)
const { rows, ...snapshot } = summary
const history = readHistory(historyPath)
const last = history.snapshots[history.snapshots.length - 1]
const changed = !last || last.day !== snapshot.day || signature(last) !== signature(snapshot)
if (changed) history.snapshots.push(snapshot)

writeFileSync(historyPath, `${JSON.stringify(history, null, 1)}\n`)
writeFileSync(latestPath, `${JSON.stringify({ ...snapshot, rows }, null, 1)}\n`)
console.log(
  `${changed ? 'Nouvel instantané' : 'Inchangé'} — site ${snapshot.downloads.site.total}, ` +
    `mises à jour ${snapshot.downloads.update.total}, mixtes ${snapshot.downloads.mixed.total}, ` +
    `adoption ${JSON.stringify(snapshot.adoption)}`
)
