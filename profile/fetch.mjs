// Reads public GitHub data for the user in config.json and saves it to data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const here = (p) => new URL(p, import.meta.url)
const token = process.env.GITHUB_TOKEN

if (!token) {
  console.log('No GITHUB_TOKEN set: skipping the fetch. Cards will use the last fetched data, or labelled sample data.')
} else {
  const { username } = JSON.parse(await readFile(here('config.json'), 'utf8'))

  // Any failure below throws, so CI stops instead of replacing real cards with sample ones.
  const query = async (body, variables) => {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'profile-cards' },
      body: JSON.stringify({ query: body, variables }),
    })
    if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${await res.text()}`)
    const json = await res.json()
    if (json.errors) throw new Error(`GitHub API error: ${json.errors.map((e) => e.message).join('; ')}`)
    if (!json.data.user) throw new Error(`GitHub user "${username}" not found`)
    return json.data.user
  }

  const user = await query(
    `query($login: String!) { user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar { totalContributions weeks { contributionDays { date contributionCount contributionLevel } } }
      }
    } }`,
    { login: username },
  )

  // Commits are only reported per span of up to a year, so ask for each active year and add them up.
  const years = user.contributionsCollection.contributionYears
  let commits = 0
  if (years.length) {
    const spans = years.map(
      (y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`,
    )
    const byYear = await query(`query($login: String!) { user(login: $login) { ${spans.join('\n')} } }`, { login: username })
    commits = Object.values(byYear).reduce((sum, y) => sum + y.totalCommitContributions, 0)
  }

  let stars = 0
  let repos = 0
  let after = null
  const languages = {}
  do {
    const { repositories } = await query(
      `query($login: String!, $after: String) { user(login: $login) {
        repositories(first: 100, after: $after, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes { stargazerCount languages(first: 50) { edges { size node { name } } } }
        }
      } }`,
      { login: username, after },
    )
    repos = repositories.totalCount
    for (const repo of repositories.nodes) {
      stars += repo.stargazerCount
      for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size
    }
    after = repositories.pageInfo.hasNextPage ? repositories.pageInfo.endCursor : null
  } while (after)

  const levels = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE']
  const calendar = user.contributionsCollection.contributionCalendar
  const data = {
    username,
    totals: {
      commits,
      pullRequests: user.pullRequests.totalCount,
      issues: user.issues.totalCount,
      stars,
      repos,
      followers: user.followers.totalCount,
    },
    languages,
    calendar: {
      total: calendar.totalContributions,
      days: calendar.weeks.flatMap((w) =>
        w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: levels.indexOf(d.contributionLevel) })),
      ),
    },
  }
  await mkdir(here('data/'), { recursive: true })
  await writeFile(here('data/github.json'), JSON.stringify(data, null, 2) + '\n')
  console.log(`Saved data for ${username}: ${commits} commits, ${repos} repos, ${calendar.totalContributions} contributions this year.`)
}
