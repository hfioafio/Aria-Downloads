import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { REPO, DISCUSSION_URL } from '../docs/stats-data.mjs'

const [owner, repo] = REPO.split('/')
const number = 2
const commentFields = 'id author { __typename login } isMinimized deletedAt publishedAt'
const connections = 'totalCount pageInfo { hasNextPage endCursor }'
const commentsQuery = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    discussion(number: $number) {
      url
      comments(first: 50, after: $cursor) {
        ${connections}
        nodes {
          ${commentFields}
          replies(first: 20) { ${connections} nodes { ${commentFields} } }
        }
      }
    }
  }
}`
const repliesQuery = `query($id: ID!, $cursor: String!) {
  node(id: $id) {
    ... on DiscussionComment {
      id
      replies(first: 50, after: $cursor) { ${connections} nodes { ${commentFields} } }
    }
  }
}`

async function* allNodes(first, next) {
  let page = first
  const total = first?.totalCount
  let received = 0
  const cursors = new Set()
  for (;;) {
    if (!Number.isSafeInteger(total) || total < 0 || total !== page?.totalCount ||
        !Array.isArray(page.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') {
      throw Error('Pagination incomplète')
    }
    received += page.nodes.length
    const { hasNextPage, endCursor } = page.pageInfo
    if (!hasNextPage && received !== total ||
        hasNextPage && (!page.nodes.length || received >= total ||
          typeof endCursor !== 'string' || !endCursor || cursors.has(endCursor))) {
      throw Error('Pagination incohérente')
    }
    yield* page.nodes
    if (!hasNextPage) return
    cursors.add(endCursor)
    page = await next(endCursor)
  }
}

export async function collectDiscussion(graphql, now = () => new Date()) {
  const seen = new Set()
  let count = 0
  function record(comment) {
    if (!comment?.id || seen.has(comment.id)) throw Error('Discussion modifiée pendant le relevé')
    seen.add(comment.id)
    const login = comment.author?.login?.toLowerCase()
    if (comment.author?.__typename === 'User' && login && login !== 'ghost' &&
        login !== owner.toLowerCase() && !login.endsWith('[bot]') &&
        !comment.isMinimized && !comment.deletedAt && comment.publishedAt) count++
  }
  async function getComments(cursor) {
    const data = await graphql(commentsQuery, { owner, repo, number, cursor })
    const discussion = data?.repository?.discussion
    if (discussion?.url !== DISCUSSION_URL) throw Error('Discussion indisponible')
    return discussion.comments
  }
  async function getReplies(id, cursor) {
    const data = await graphql(repliesQuery, { id, cursor })
    if (data?.node?.id !== id) throw Error('Commentaire indisponible')
    return data.node.replies
  }
  for await (const comment of allNodes(await getComments(null), getComments)) {
    record(comment)
    for await (const reply of allNodes(comment.replies, cursor => getReplies(comment.id, cursor))) {
      record(reply)
    }
  }
  return { count, at: now().toISOString(), url: DISCUSSION_URL }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [output] = process.argv.slice(2)
  const token = process.env.GITHUB_TOKEN
  if (!output || !token) throw Error('Chemin du relevé et jeton GitHub Actions requis')
  const deadline = AbortSignal.timeout(90_000)
  const snapshot = await collectDiscussion(async (query, variables) => {
    const response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)])
    })
    if (!response.ok) throw Error('GitHub indisponible')
    const payload = await response.json()
    if (payload.errors?.length) throw Error('Requête GitHub incomplète')
    return payload.data
  }).catch(() => {
    console.warn('::warning::Discussion GitHub indisponible. Le dernier relevé est conservé s’il existe.')
    return null
  })
  if (snapshot) {
    writeFileSync(output, JSON.stringify(snapshot, null, 2) + '\n')
    console.log('Réponses extérieures relevées', snapshot.count)
  }
}
