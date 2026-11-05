/**
 * GitHub's own ranking is a loose full-text match ordered by stars, which is
 * why `find-skills` used to answer with a photo-geolocation skill. These tests
 * pin the two levers that fix it: the name qualifier, and a local ranking that
 * puts the repository actually named `find-skills` first.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { githubQueryTerms, searchGithubRepos } from './search.js'

interface Repo {
  full_name: string
  html_url?: string
  description?: string
  stargazers_count?: number
  topics?: string[]
}

function repo(fullName: string, stars: number, description = '', topics: string[] = []): Repo {
  return {
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    description,
    stargazers_count: stars,
    topics,
  }
}

function answerWith(pages: Repo[][]): { queries: string[] } {
  const queries: string[] = []
  let call = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      queries.push(new URL(url).searchParams.get('q') ?? '')
      const items = pages[Math.min(call, pages.length - 1)] ?? []
      call += 1
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ items }),
      } as unknown as Response
    }),
  )
  return { queries }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('searchGithubRepos', () => {
  it('asks GitHub for the name and ranks an exact name above a starred lookalike', async () => {
    const { queries } = answerWith([
      [
        // Star-sorted this one wins by a thousand stars; its *name* is unrelated.
        repo('Oldcircle/geo-sleuth', 5978, 'An agent skill that finds where a photo was taken'),
        repo('Neeeophytee/finding-unknowns-skills', 363, '14 installable skills for Claude Code'),
        repo('su-ron/find-skills', 8, 'Find the right skill for any task'),
      ],
    ])

    const hits = await searchGithubRepos('find-skills', 10)

    expect(queries).toEqual(['find-skills in:name'])
    // `geo-sleuth` is the repo GitHub actually returned first: its description
    // mentions both words, but its name carries neither, so it is not an answer.
    expect(hits.map((h) => h.installRef)).toEqual([
      'su-ron/find-skills',
      'Neeeophytee/finding-unknowns-skills',
    ])
    expect(hits[0]).toMatchObject({ source: 'github', name: 'find-skills', stars: 8 })
  })

  it('never returns a repository whose own name does not carry the query', async () => {
    const { queries } = answerWith([
      [
        repo('acme/pdf-skill-tools', 900, 'A skill that turns PDFs into markdown'),
        repo('big/pdf', 50_000, 'Everything about the PDF format, plus a pdf skill'),
        repo('other/agent-skills', 300, 'Skills for many tasks', ['pdf', 'agent-skills']),
      ],
    ])

    const hits = await searchGithubRepos('pdf skill', 10)

    expect(queries).toEqual(['pdf skill in:name'])
    // `other/agent-skills` mentions both words in its description and topics,
    // `big/pdf` half of them — neither name carries the query, so neither is an
    // answer. Fewer hits beat lookalikes that fill the list.
    expect(hits.map((h) => h.installRef)).toEqual(['acme/pdf-skill-tools'])
  })

  it("passes a caller's own qualifier through untouched", async () => {
    const { queries } = answerWith([[repo('acme/thing', 1)]])

    await searchGithubRepos('topic:agent-skills pdf', 5)

    expect(queries).toEqual(['topic:agent-skills pdf'])
  })

  it('says nothing for a blank query instead of searching for it', async () => {
    const { queries } = answerWith([[]])
    await expect(searchGithubRepos('   ', 5)).resolves.toEqual([])
    expect(queries).toEqual([])
  })
})

describe('githubQueryTerms', () => {
  it('splits punctuation and drops qualifiers and one-letter noise', () => {
    expect(githubQueryTerms('find-skills in:name a')).toEqual(['find', 'skills'])
  })
})
