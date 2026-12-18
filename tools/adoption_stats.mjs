// Take one snapshot of the external signals. Keep old mixed download series out of the
// publication path and do not read any release asset content.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { REPO, fetchPublicReleases, normalizeFrame, summarize } from '../docs/stats-data.mjs'

const [historyPath, latestPath] = process.argv.slice(2)
if (!historyPath || !latestPath) throw Error('Expected history and latest snapshot paths')
const repo = process.env.GITHUB_REPOSITORY || REPO
const source = process.env.STATS_RELEASES_FILE
  ? JSON.parse(readFileSync(process.env.STATS_RELEASES_FILE, 'utf8'))
  : await fetchPublicReleases(repo, process.env.GITHUB_TOKEN ? {Authorization: `Bearer ${process.env.GITHUB_TOKEN}`} : {})
const current = summarize(source)
const stored = existsSync(historyPath) ? JSON.parse(readFileSync(historyPath,'utf8')) : {snapshots:[]}
if (!Array.isArray(stored.snapshots) || (stored.repo && stored.repo !== repo)) throw Error('Historique invalide')
const snapshots = stored.snapshots.map(normalizeFrame).filter(Boolean)
const last = snapshots.at(-1)
const changed = !last || current.day !== last.day || current.version !== last.version ||
  JSON.stringify(current.signals) !== JSON.stringify(last.signals)
if (changed) snapshots.push(current)
writeFileSync(historyPath, JSON.stringify({schema:2,repo,snapshots},null,1) + '\n')
writeFileSync(latestPath, JSON.stringify(current,null,1) + '\n')
console.log(changed ? 'Nouveau relevé extérieur' : 'Relevé inchangé', current.day)
