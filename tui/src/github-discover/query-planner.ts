/**
 * Query normalization, typo correction, CN<->EN expansion, and multi-lane
 * GitHub search planner.
 *
 * Key design choices driven by empirical GitHub API behavior:
 *   1. NEVER emit `topic:a OR topic:b` — GitHub's search parser frequently
 *      returns 0 hits for compound qualifier ORs. Run clean parallel lanes
 *      and merge with RRF instead.
 *   2. Split glued tokens (`playwrightmcp` -> `playwright` + `mcp`) and
 *      camelCase/kebab/CJK-Latin boundaries.
 *   3. Apply conservative Damerau-Levenshtein typo correction against the
 *      canonical tech vocabulary so `playwrigt` finds `playwright-mcp`.
 *   4. When authenticated (token available), add `/search/code` lanes for
 *      `SKILL.md`, `mcp.json`, `@modelcontextprotocol/sdk`, and `.plugin.mjs`.
 */
import { ALIAS_MAP, CANONICAL_VOCAB, CATEGORY_WORDS, CN_EN_MAP, STOP_WORDS } from './dictionary.js'
import type {
  DiscoverKind,
  PlannedLane,
  QueryConcept,
  QueryCorrection,
  QueryPlan,
  QueryTranslation,
} from './types.js'

const DIRECT_REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/
const GITHUB_URL_RE =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:[/?#].*)?$/i
const HAS_CJK_RE = /[\u3400-\u9fff]/
const GLUED_SUFFIXES = ['mcp', 'skill', 'skills', 'plugin', 'plugins', 'server', 'cli'] as const

/** Parse a direct `owner/repo` or GitHub repository URL if present. */
export function extractDirectRepo(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return undefined
  const urlMatch = GITHUB_URL_RE.exec(trimmed)
  if (urlMatch) {
    const owner = urlMatch[1]!
    const repo = urlMatch[2]!.replace(/\.git$/i, '')
    if (!RESERVED_GITHUB_ROOTS.has(owner.toLowerCase())) return `${owner}/${repo}`
    return undefined
  }
  const directMatch = DIRECT_REPO_RE.exec(trimmed)
  if (directMatch) {
    const owner = directMatch[1]!
    const repo = directMatch[2]!.replace(/\.git$/i, '')
    if (!RESERVED_GITHUB_ROOTS.has(owner.toLowerCase())) return `${owner}/${repo}`
  }
  return undefined
}

const RESERVED_GITHUB_ROOTS = new Set([
  'search',
  'topics',
  'explore',
  'trending',
  'settings',
  'notifications',
  'marketplace',
  'sponsors',
  'orgs',
])

/** Optimal String Alignment (Damerau-Levenshtein) distance with early cutoff. */
export function damerauLevenshtein(a: string, b: string, maxDist = 2): number {
  if (a === b) return 0
  const al = a.length
  const bl = b.length
  if (Math.abs(al - bl) > maxDist) return maxDist + 1
  if (al === 0) return bl
  if (bl === 0) return al

  const dp: number[][] = Array.from({ length: al + 1 }, () => new Array<number>(bl + 1).fill(0))
  for (let i = 0; i <= al; i += 1) dp[i]![0] = i
  for (let j = 0; j <= bl; j += 1) dp[0]![j] = j

  for (let i = 1; i <= al; i += 1) {
    let rowMin = maxDist + 1
    for (let j = 1; j <= bl; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let val = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2]![j - 2]! + 1)
      }
      dp[i]![j] = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return maxDist + 1
  }
  return dp[al]![bl]!
}

/** Character bigram Dice coefficient in [0, 1]. */
export function bigramDice(a: string, b: string): number {
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0
  const counts = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2)
    counts.set(bg, (counts.get(bg) ?? 0) + 1)
  }
  let shared = 0
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2)
    const n = counts.get(bg) ?? 0
    if (n > 0) {
      shared += 1
      counts.set(bg, n - 1)
    }
  }
  return (2 * shared) / (a.length - 1 + (b.length - 1))
}

const VOCAB_SET = new Set<string>(CANONICAL_VOCAB)

/** Try correcting a single misspelled Latin word against the tech vocabulary. */
export function correctTypo(word: string): string | null {
  const lower = word.toLowerCase()
  if (lower.length < 4 || VOCAB_SET.has(lower) || lower in ALIAS_MAP || lower in CATEGORY_WORDS) {
    return null
  }
  const maxDist = lower.length >= 6 ? 2 : 1
  let best: string | null = null
  let bestScore = -1

  for (const cand of CANONICAL_VOCAB) {
    if (Math.abs(cand.length - lower.length) > maxDist) continue
    // Require first or last char match for short words to prevent unrelated hops.
    if (lower.length <= 5 && cand[0] !== lower[0] && cand.at(-1) !== lower.at(-1)) continue
    const dist = damerauLevenshtein(lower, cand, maxDist)
    if (dist > maxDist) continue
    const dice = bigramDice(lower, cand)
    if (dist === 2 && dice < 0.55) continue
    const score = (maxDist + 1 - dist) * 2 + dice + (cand[0] === lower[0] ? 0.3 : 0)
    if (score > bestScore) {
      bestScore = score
      best = cand
    }
  }
  return best
}

/**
 * Tokenize raw query into clean Latin and CJK chunks, splitting camelCase,
 * CJK/Latin transitions, punctuation, and glued suffixes like `playwrightmcp`.
 */
export function tokenizeQuery(raw: string): string[] {
  const withBoundaries = raw
    // Insert spaces between CJK and ASCII alphanumerics.
    .replace(/([\u3400-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u3400-\u9fff])/g, '$1 $2')
    // Split camelCase (`playwrightMCP` -> `playwright MCP`, `mcpServer` -> `mcp Server`).
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')

  const rawTokens = withBoundaries
    .split(/[\s,;|/\\:：，。！？、()（）[\]{}<>"'`~]+/)
    .map((t) => t.trim())
    .filter(Boolean)

  const out: string[] = []
  for (const token of rawTokens) {
    const lower = token.toLowerCase()
    if (HAS_CJK_RE.test(lower)) {
      out.push(lower)
      continue
    }
    // Split hyphen/underscore words unless they are known compound tokens.
    if (
      (lower.includes('-') || lower.includes('_')) &&
      !VOCAB_SET.has(lower) &&
      !(lower in CATEGORY_WORDS)
    ) {
      const parts = lower.split(/[-_]+/).filter(Boolean)
      for (const p of parts) out.push(...splitGluedToken(p))
      continue
    }
    out.push(...splitGluedToken(lower))
  }
  return out
}

function splitGluedToken(token: string): string[] {
  if (VOCAB_SET.has(token) || token in ALIAS_MAP || token in CATEGORY_WORDS) return [token]
  for (const suffix of GLUED_SUFFIXES) {
    if (token.length >= suffix.length + 3 && token.endsWith(suffix)) {
      const stem = token.slice(0, -suffix.length)
      return [stem, suffix]
    }
    if (token.length >= suffix.length + 3 && token.startsWith(suffix)) {
      const rest = token.slice(suffix.length)
      if (rest.length >= 3) return [suffix, rest]
    }
  }
  return [token]
}

const SORTED_CN_ENTRIES = [...CN_EN_MAP].sort((a, b) => b[0].length - a[0].length)

/** Longest-match extraction of known Chinese tech phrases inside a CJK chunk. */
function expandCjkChunk(chunk: string): {
  translations: QueryTranslation[]
  matchedParts: string[]
  remainder: string
} {
  const translations: QueryTranslation[] = []
  const matchedParts: string[] = []
  let rest = chunk

  for (const [cn, enList] of SORTED_CN_ENTRIES) {
    if (!rest.includes(cn)) continue
    translations.push({ from: cn, to: [...enList] })
    matchedParts.push(cn)
    rest = rest.split(cn).join(' ')
  }
  return {
    translations,
    matchedParts,
    remainder: rest.replace(/\s+/g, '').trim(),
  }
}

function unique(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const k = item.toLowerCase()
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(item)
  }
  return out
}

export function planGithubSearch(input: {
  query: string
  kind?: DiscoverKind
  language?: string
  hasToken: boolean
  includeCode?: boolean
}): QueryPlan {
  const raw = input.query.trim()
  const requestedKind: DiscoverKind = input.kind ?? 'all'
  const directRepo = extractDirectRepo(raw)
  const rawTokens = tokenizeQuery(raw)

  const corrections: QueryCorrection[] = []
  const translations: QueryTranslation[] = []
  const concepts: QueryConcept[] = []
  const englishTerms: string[] = []
  const cjkTerms: string[] = []

  let inferredCategoryFromWords: DiscoverKind | null = null

  for (const tok of rawTokens) {
    if (STOP_WORDS.has(tok)) continue

    if (HAS_CJK_RE.test(tok)) {
      if (tok in CATEGORY_WORDS) {
        inferredCategoryFromWords ??= CATEGORY_WORDS[tok]!
        concepts.push({ source: tok, variants: [tok, CATEGORY_WORDS[tok]!], isCategoryWord: true })
        continue
      }
      const expanded = expandCjkChunk(tok)
      if (expanded.translations.length > 0) {
        for (const tr of expanded.translations) {
          if (tr.from in CATEGORY_WORDS) {
            inferredCategoryFromWords ??= CATEGORY_WORDS[tr.from]!
            concepts.push({
              source: tr.from,
              variants: unique([tr.from, ...tr.to]),
              isCategoryWord: true,
            })
            continue
          }
          translations.push(tr)
          cjkTerms.push(tr.from)
          // Compound Chinese phrases (>=4 chars like "浏览器自动化", "代码审查") carry
          // two distinct concepts; keep up to 2 primary English terms for tighter recall,
          // while single-concept nouns ("数据库") keep 1 primary term + synonyms for scoring.
          const primaryCount = tr.from.length >= 4 && tr.to.length >= 2 ? 2 : 1
          for (let i = 0; i < primaryCount; i += 1) {
            englishTerms.push(tr.to[i]!)
          }
          concepts.push({
            source: tr.from,
            variants: unique([tr.from, ...tr.to]),
            isCategoryWord: false,
          })
        }
        if (expanded.remainder && !STOP_WORDS.has(expanded.remainder)) {
          if (expanded.remainder in CATEGORY_WORDS) {
            inferredCategoryFromWords ??= CATEGORY_WORDS[expanded.remainder]!
          } else {
            cjkTerms.push(expanded.remainder)
            concepts.push({
              source: expanded.remainder,
              variants: [expanded.remainder],
              isCategoryWord: false,
            })
          }
        }
      } else {
        cjkTerms.push(tok)
        concepts.push({ source: tok, variants: [tok], isCategoryWord: false })
      }
      continue
    }

    // Latin/numeric token
    if (tok in CATEGORY_WORDS) {
      const cat = CATEGORY_WORDS[tok]!
      inferredCategoryFromWords ??= cat
      concepts.push({
        source: tok,
        variants: unique([tok, ...(ALIAS_MAP[tok] ?? [])]),
        isCategoryWord: true,
      })
      continue
    }

    const fixed = correctTypo(tok)
    const canonical = fixed ?? tok
    if (fixed) corrections.push({ from: tok, to: fixed })

    const aliases = ALIAS_MAP[canonical] ?? []
    englishTerms.push(canonical)
    concepts.push({
      source: canonical,
      variants: unique([canonical, ...aliases, ...(fixed ? [tok] : [])]),
      isCategoryWord: false,
    })
  }

  const dedupEnglish = unique(englishTerms)
  const dedupCjk = unique(cjkTerms)
  const effectiveKind: DiscoverKind =
    requestedKind !== 'all' ? requestedKind : (inferredCategoryFromWords ?? 'all')

  const langQual = input.language?.trim()
    ? ` language:${input.language.trim().replace(/[^A-Za-z0-9+#._-]/g, '')}`
    : ''

  const lanes = buildLanes({
    raw,
    directRepo,
    kind: effectiveKind,
    explicitKind: requestedKind,
    englishTerms: dedupEnglish,
    cjkTerms: dedupCjk,
    langQual,
    hasToken: input.hasToken,
    includeCode: input.includeCode ?? input.hasToken,
  })

  return {
    raw,
    normalized: [...dedupEnglish, ...dedupCjk].join(' ') || raw,
    kind: requestedKind,
    inferredKind: effectiveKind,
    ...(directRepo ? { directRepo } : {}),
    concepts,
    englishTerms: dedupEnglish,
    cjkTerms: dedupCjk,
    corrections,
    translations,
    lanes,
  }
}

function buildLanes(params: {
  raw: string
  directRepo?: string
  kind: DiscoverKind
  explicitKind: DiscoverKind
  englishTerms: string[]
  cjkTerms: string[]
  langQual: string
  hasToken: boolean
  includeCode: boolean
}): PlannedLane[] {
  const { directRepo, kind, englishTerms, cjkTerms, langQual, hasToken, includeCode } = params
  if (directRepo) return []

  const coreEn = englishTerms.slice(0, 4).join(' ').trim()
  const primaryEn = englishTerms[0] ?? ''
  const secondEn = englishTerms[1] ?? ''
  const pairEn = [primaryEn, secondEn].filter(Boolean).join(' ')
  const rawCjk = cjkTerms.slice(0, 3).join(' ').trim()
  const baseQuery = coreEn || rawCjk || params.raw
  const lanes: PlannedLane[] = []

  const addLane = (lane: PlannedLane): void => {
    const q = lane.q.trim()
    if (!q) return
    if (
      lanes.some(
        (existing) => existing.api === lane.api && existing.q.toLowerCase() === q.toLowerCase(),
      )
    ) {
      return
    }
    lanes.push({ ...lane, q })
  }

  // Budget lanes cleanly: authenticated token allows richer multi-lane + code search;
  // anonymous stays lean (2-3 lanes) to respect GitHub's 10 req/min unauthenticated cap.
  if (kind === 'mcp') {
    addLane({
      id: 'mcp-main',
      api: 'repos',
      q: `${baseQuery} mcp${langQual}`,
      weight: 1.38,
      label: 'MCP 主检索',
      perPage: 20,
    })
    if (primaryEn) {
      addLane({
        id: 'mcp-topic',
        api: 'repos',
        q: `${pairEn} topic:mcp-server${langQual}`,
        weight: 1.3,
        label: 'MCP Topic',
        perPage: 20,
      })
    }
    if (hasToken && includeCode && primaryEn) {
      addLane({
        id: 'mcp-code-sdk',
        api: 'code',
        q: `"@modelcontextprotocol/sdk" ${primaryEn} filename:package.json`,
        weight: 1.15,
        label: 'MCP SDK 代码检索',
        perPage: 15,
      })
    }
    if (hasToken && primaryEn) {
      addLane({
        id: 'mcp-name',
        api: 'repos',
        q: `${primaryEn} mcp in:name,description${langQual}`,
        weight: 1.1,
        label: 'MCP 名称/描述检索',
        perPage: 15,
      })
    }
    return lanes
  }

  if (kind === 'skill') {
    if (hasToken && includeCode) {
      addLane({
        id: 'skill-code-md',
        api: 'code',
        q: `filename:SKILL.md ${pairEn || baseQuery}`,
        weight: 1.55,
        label: 'SKILL.md 代码直检',
        perPage: 20,
      })
    }
    addLane({
      id: 'skill-topic',
      api: 'repos',
      q: `${pairEn || baseQuery} topic:agent-skills${langQual}`,
      weight: 1.35,
      label: 'Agent Skills Topic',
      perPage: 20,
    })
    addLane({
      id: 'skill-main',
      api: 'repos',
      q: `${baseQuery} "SKILL.md" claude${langQual}`,
      weight: 1.25,
      label: 'Skill 仓库主检索',
      perPage: 20,
    })
    if (hasToken) {
      addLane({
        id: 'skill-claude-topic',
        api: 'repos',
        q: `${pairEn || baseQuery} claude skills${langQual}`,
        weight: 1.05,
        label: 'Claude Skills 扩展',
        perPage: 15,
      })
    }
    return lanes
  }

  if (kind === 'plugin') {
    addLane({
      id: 'plugin-main',
      api: 'repos',
      q: `${baseQuery} claude plugin${langQual}`,
      weight: 1.3,
      label: 'Agent 插件主检索',
      perPage: 20,
    })
    addLane({
      id: 'plugin-topic',
      api: 'repos',
      q: `${pairEn || baseQuery} topic:claude-code-plugin${langQual}`,
      weight: 1.25,
      label: 'Plugin Topic',
      perPage: 20,
    })
    if (hasToken && includeCode && primaryEn) {
      addLane({
        id: 'plugin-code',
        api: 'code',
        q: `${primaryEn} filename:plugin.json`,
        weight: 1.1,
        label: 'plugin.json 代码检索',
        perPage: 15,
      })
    }
    if (hasToken) {
      addLane({
        id: 'plugin-mcp',
        api: 'repos',
        q: `${baseQuery} agent plugin mcp${langQual}`,
        weight: 1.05,
        label: '插件/MCP 联合检索',
        perPage: 15,
      })
    }
    return lanes
  }

  if (kind === 'project') {
    addLane({
      id: 'project-main',
      api: 'repos',
      q: `${baseQuery}${langQual}`,
      weight: 1.3,
      label: '项目主检索',
      perPage: 20,
    })
    if (coreEn) {
      addLane({
        id: 'project-name-desc',
        api: 'repos',
        q: `${coreEn} in:name,description${langQual}`,
        weight: 1.2,
        label: '名称/描述精准检索',
        perPage: 20,
      })
    }
    if (rawCjk && coreEn && hasToken) {
      addLane({
        id: 'project-cjk',
        api: 'repos',
        q: `${rawCjk}${langQual}`,
        weight: 0.9,
        label: '中文原词补充',
        perPage: 12,
      })
    }
    return lanes
  }

  // `kind === 'all'` with no category word inferred: balanced ecosystem + project search
  addLane({
    id: 'all-main',
    api: 'repos',
    q: `${baseQuery}${langQual}`,
    weight: 1.25,
    label: '综合主检索',
    perPage: 20,
  })
  addLane({
    id: 'all-mcp',
    api: 'repos',
    q: `${pairEn || baseQuery} mcp${langQual}`,
    weight: 1.15,
    label: 'MCP 生态路',
    perPage: 15,
  })
  if (hasToken && includeCode && primaryEn) {
    addLane({
      id: 'all-skill-code',
      api: 'code',
      q: `filename:SKILL.md ${primaryEn}`,
      weight: 1.2,
      label: 'SKILL.md 代码路',
      perPage: 12,
    })
  } else if (hasToken) {
    addLane({
      id: 'all-skill',
      api: 'repos',
      q: `${pairEn || baseQuery} topic:agent-skills${langQual}`,
      weight: 1.05,
      label: 'Skill 生态路',
      perPage: 12,
    })
  }
  return lanes
}
