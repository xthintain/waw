/**
 * Local fuzzy re-ranker, RRF fusion, ecosystem category classifier, and
 * noise/star-bias suppressor for GitHub search candidates.
 *
 * Pure module — zero network or filesystem I/O.
 */
import { NOISE_PATTERNS, OFFICIAL_ECOSYSTEM_ORGS } from './dictionary.js'
import { bigramDice, damerauLevenshtein, tokenizeQuery } from './query-planner.js'
import type {
  DetectedKind,
  DiscoverHit,
  DiscoverKind,
  DiscoverSignals,
  InstallKind,
  QueryConcept,
  QueryPlan,
} from './types.js'

/** Normalized raw repository candidate gathered from one or more GitHub lanes. */
export interface RawRepoCandidate {
  fullName: string
  owner: string
  repo: string
  url: string
  description: string
  topics: string[]
  stars: number
  forks: number
  language: string
  license: string
  updatedAt: string
  defaultBranch: string
  archived: boolean
  /** Lane hits: lane weight + 0-based rank in that lane. */
  laneHits: Array<{
    laneId: string
    api: 'repos' | 'code'
    weight: number
    rank: number
    label: string
  }>
  /** Matching file paths discovered via `/search/code` (e.g. `skills/pdf/SKILL.md`). */
  codePaths: string[]
}

const RRF_K = 20

const SKILL_TOPICS = new Set([
  'agent-skills',
  'agent-skill',
  'claude-skills',
  'claude-skill',
  'claude-code-skills',
  'codex-skills',
  'ai-skills',
  'skill-md',
  'skills',
])

const MCP_TOPICS = new Set([
  'mcp',
  'mcp-server',
  'mcp-servers',
  'model-context-protocol',
  'modelcontextprotocol',
  'fastmcp',
  'mcp-client',
  'mcp-tools',
])

const PLUGIN_TOPICS = new Set([
  'claude-code-plugin',
  'claude-plugin',
  'waw-plugin',
  'agent-plugin',
  'opencode-plugin',
  'cursor-plugin',
  'vscode-extension',
  'plugin',
  'plugins',
])

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function splitFieldTokens(text: string): string[] {
  if (!text) return []
  return tokenizeQuery(text)
}

/** Fuzzy match score in [0, 1] of a single variant token against a token list & raw lowercase string. */
function scoreVariantAgainstField(
  variant: string,
  fieldRaw: string,
  fieldTokens: string[],
): number {
  const v = variant.toLowerCase()
  if (!v || !fieldRaw) return 0

  for (const ft of fieldTokens) {
    if (ft === v) return 1.0
  }

  // Exact substring match (especially strong for CJK or compound repo names like `pgmcp`)
  if (fieldRaw.includes(v)) {
    if (v.length >= 3 || /[\u3400-\u9fff]/.test(v)) return 0.88
    // Short 2-char ASCII token: only count on word boundary or prefix
    for (const ft of fieldTokens) {
      if (ft.startsWith(v) || ft.endsWith(v)) return 0.78
    }
    return 0.45
  }

  // Fuzzy token-to-token comparison (typo & morphological tolerance)
  if (v.length < 3 || /[\u3400-\u9fff]/.test(v)) return 0
  let best = 0
  const maxDist = v.length >= 6 ? 2 : 1
  for (const ft of fieldTokens) {
    if (ft.length < 3) continue
    if (ft.startsWith(v) || v.startsWith(ft)) {
      const ratio = Math.min(ft.length, v.length) / Math.max(ft.length, v.length)
      if (ratio >= 0.6) best = Math.max(best, 0.82 * ratio + 0.1)
    }
    if (Math.abs(ft.length - v.length) <= maxDist) {
      const dist = damerauLevenshtein(v, ft, maxDist)
      if (dist === 1) best = Math.max(best, 0.78)
      else if (dist === 2 && v.length >= 6) best = Math.max(best, 0.62)
    }
    const dice = bigramDice(v, ft)
    if (dice >= 0.52) best = Math.max(best, dice * 0.68)
  }
  return best
}

interface FieldMatchSummary {
  score: number
  coverage: number
  matchedName: boolean
  matchedTopic: boolean
  matchedCode: boolean
  matchedDesc: boolean
}

function computeFieldFuzzyScore(
  cand: RawRepoCandidate,
  concepts: QueryConcept[],
): FieldMatchSummary {
  const domainConcepts = concepts.filter((c) => !c.isCategoryWord)
  const activeConcepts = domainConcepts.length > 0 ? domainConcepts : concepts
  if (activeConcepts.length === 0) {
    return {
      score: 0.5,
      coverage: 1,
      matchedName: false,
      matchedTopic: false,
      matchedCode: false,
      matchedDesc: false,
    }
  }

  const repoRaw = cand.repo.toLowerCase()
  const ownerRaw = cand.owner.toLowerCase()
  const descRaw = cand.description.toLowerCase()
  const topicsRaw = cand.topics.join(' ').toLowerCase()
  const codeRaw = cand.codePaths.join(' ').toLowerCase()

  const repoTokens = splitFieldTokens(cand.repo)
  const ownerTokens = splitFieldTokens(cand.owner)
  const descTokens = splitFieldTokens(cand.description)
  const topicTokens = cand.topics.flatMap((t) => [t.toLowerCase(), ...splitFieldTokens(t)])
  const codeTokens = splitFieldTokens(cand.codePaths.join(' '))

  let totalScore = 0
  let coveredCount = 0
  let matchedName = false
  let matchedTopic = false
  let matchedCode = false
  let matchedDesc = false

  for (const concept of activeConcepts) {
    let bestForConcept = 0
    for (const variant of concept.variants) {
      const sName = scoreVariantAgainstField(variant, repoRaw, repoTokens) * 1.0
      const sTopic = scoreVariantAgainstField(variant, topicsRaw, topicTokens) * 0.84
      const sCode = scoreVariantAgainstField(variant, codeRaw, codeTokens) * 0.82
      const sDesc = scoreVariantAgainstField(variant, descRaw, descTokens) * 0.72
      const sOwner = scoreVariantAgainstField(variant, ownerRaw, ownerTokens) * 0.55

      if (sName >= 0.7) matchedName = true
      if (sTopic >= 0.65) matchedTopic = true
      if (sCode >= 0.6) matchedCode = true
      if (sDesc >= 0.58) matchedDesc = true

      bestForConcept = Math.max(bestForConcept, sName, sTopic, sCode, sDesc, sOwner)
    }
    if (bestForConcept >= 0.45) coveredCount += 1
    totalScore += bestForConcept
  }

  const avg = totalScore / activeConcepts.length
  const coverage = coveredCount / activeConcepts.length
  // Blend average strength with concept coverage so multi-word queries strongly reward covering all concepts.
  const combined = clamp(avg * 0.68 + coverage * 0.32, 0, 1)

  return {
    score: combined,
    coverage,
    matchedName,
    matchedTopic,
    matchedCode,
    matchedDesc,
  }
}

export function classifyCandidate(cand: RawRepoCandidate): {
  kind: DetectedKind
  secondaryKinds: DetectedKind[]
  signals: DiscoverSignals
  confidence: Record<DetectedKind, number>
} {
  const nameLower = cand.repo.toLowerCase()
  const nameTokens = new Set(splitFieldTokens(cand.repo))
  const fullLower = cand.fullName.toLowerCase()
  const descLower = cand.description.toLowerCase()
  const topicsLower = cand.topics.map((t) => t.toLowerCase())
  const topicSet = new Set(topicsLower)

  const skillPaths = cand.codePaths.filter((p) => /(?:^|\/)SKILL\.md$/i.test(p))
  const hasSkillMd = skillPaths.length > 0 || /\bskill\.md\b/i.test(cand.description)

  const mcpHints: string[] = []
  const pluginHints: string[] = []

  // --- Skill score ---
  let skillConf = 0
  if (skillPaths.length > 0) skillConf += 0.9
  else if (/\bskill\.md\b/i.test(cand.description)) skillConf += 0.65
  if (topicsLower.some((t) => SKILL_TOPICS.has(t))) skillConf += 0.65
  if (
    nameTokens.has('skill') ||
    nameTokens.has('skills') ||
    /(?:^|[-_])skills?(?:$|[-_])/.test(nameLower)
  ) {
    const aiCtx =
      /(claude|agent|codex|cursor|copilot|llm|ai|anthropic|openclaw|clawhub|waw|prompt)/i.test(
        `${fullLower} ${descLower} ${topicsLower.join(' ')}`,
      )
    skillConf += aiCtx ? 0.58 : 0.15
  }
  if (/\b(agent skills?|claude(?: code)? skills?|codex skills?)\b/i.test(descLower)) {
    skillConf += 0.55
  }

  // --- MCP score ---
  let mcpConf = 0
  if (topicsLower.some((t) => MCP_TOPICS.has(t))) {
    mcpConf += 0.72
    mcpHints.push('topic:mcp')
  }
  if (
    nameTokens.has('mcp') ||
    /(?:^|[-_])mcp(?:$|[-_])|mcpserver|fastmcp/i.test(nameLower) ||
    /mcp/i.test(nameLower)
  ) {
    const exactWord =
      nameTokens.has('mcp') || /(?:^|[-_])mcp(?:$|[-_])|mcpserver|fastmcp/i.test(nameLower)
    mcpConf += exactWord ? 0.75 : 0.45
    mcpHints.push('name:mcp')
  }
  if (/\b(model context protocol|mcp server|mcp-server|fastmcp)\b/i.test(descLower)) {
    mcpConf += 0.68
    mcpHints.push('desc:mcp')
  } else if (/\bmcp\b/i.test(descLower)) {
    mcpConf += 0.35
    mcpHints.push('desc:mcp')
  }
  if (
    cand.codePaths.some((p) => /(?:^|\/)(?:mcp\.json|server\.json|package\.json)$/i.test(p)) &&
    cand.laneHits.some((h) => h.laneId.startsWith('mcp-code'))
  ) {
    mcpConf += 0.7
    mcpHints.push('code:mcp-sdk')
  }

  // --- Plugin score ---
  let pluginConf = 0
  const pluginCodeFiles = cand.codePaths.filter((p) =>
    /\.plugin\.mjs$|(?:^|\/)plugin\.json$/i.test(p),
  )
  if (pluginCodeFiles.length > 0) {
    pluginConf += 0.85
    pluginHints.push(...pluginCodeFiles.slice(0, 2))
  }
  if (topicsLower.some((t) => PLUGIN_TOPICS.has(t))) {
    pluginConf += 0.68
    pluginHints.push('topic:plugin')
  }
  if (
    nameTokens.has('plugin') ||
    nameTokens.has('plugins') ||
    /(?:^|[-_])plugins?(?:$|[-_])|extension/i.test(nameLower)
  ) {
    const aiCtx = /(claude|agent|waw|cursor|codex|opencode|vscode|mcp|ai|llm)/i.test(
      `${fullLower} ${descLower} ${topicsLower.join(' ')}`,
    )
    pluginConf += aiCtx ? 0.6 : 0.32
    pluginHints.push('name:plugin')
  }
  if (/\b(claude(?: code)? plugin|waw plugin|agent plugin|plugin for)\b/i.test(descLower)) {
    pluginConf += 0.55
    pluginHints.push('desc:plugin')
  }

  const officialOrg = OFFICIAL_ECOSYSTEM_ORGS.has(cand.owner.toLowerCase())

  const confidence: Record<DetectedKind, number> = {
    skill: clamp(skillConf, 0, 1.5),
    mcp: clamp(mcpConf, 0, 1.5),
    plugin: clamp(pluginConf, 0, 1.5),
    project: 0.4,
  }

  // Pick primary kind by highest confidence above threshold; fallback to `project`.
  const scored: Array<[DetectedKind, number]> = (
    [
      ['skill', confidence.skill],
      ['mcp', confidence.mcp],
      ['plugin', confidence.plugin],
    ] as Array<[DetectedKind, number]>
  ).sort((a, b) => b[1] - a[1])

  const top = scored[0]!
  const kind: DetectedKind = top[1] >= 0.5 ? top[0] : 'project'
  const secondaryKinds: DetectedKind[] = scored
    .filter(([k, v]) => k !== kind && v >= 0.5)
    .map(([k]) => k)

  // Ensure `topicSet` unused check is clean by preserving deduplicated topics.
  const signals: DiscoverSignals = {
    hasSkillMd,
    skillPaths: skillPaths.slice(0, 6),
    mcpHints: [...new Set(mcpHints)],
    pluginHints: [...new Set(pluginHints)],
    officialOrg,
    archived: cand.archived,
    topics: [...topicSet].slice(0, 8),
  }

  return { kind, secondaryKinds, signals, confidence }
}

function isNoiseRepo(cand: RawRepoCandidate): boolean {
  const haystack = `${cand.fullName} ${cand.description} ${cand.topics.join(' ')}`
  return NOISE_PATTERNS.some((re) => re.test(haystack))
}

function isAwesomeList(cand: RawRepoCandidate): boolean {
  return (
    /^awesome[-_]/i.test(cand.repo) ||
    cand.topics.some((t) => t.toLowerCase() === 'awesome' || t.toLowerCase() === 'awesome-list') ||
    /\bcurated list of\b/i.test(cand.description)
  )
}

function recencyBonus(updatedAt: string): number {
  const ts = Date.parse(updatedAt)
  if (!Number.isFinite(ts)) return 0
  const ageDays = (Date.now() - ts) / 86_400_000
  if (ageDays <= 45) return 0.06
  if (ageDays <= 180) return 0.03
  if (ageDays <= 365) return 0.01
  if (ageDays > 1100) return -0.06
  return 0
}

function deriveSkillSubdir(skillPaths: string[], concepts: QueryConcept[]): string | undefined {
  if (skillPaths.length === 0) return undefined
  // Prefer a SKILL.md whose directory name matches one of the query concepts.
  const variants = concepts
    .filter((c) => !c.isCategoryWord)
    .flatMap((c) => c.variants.map((v) => v.toLowerCase()))

  let bestPath = skillPaths[0]!
  let bestScore = -1
  for (const p of skillPaths) {
    const dir = p.replace(/(?:^|\/)SKILL\.md$/i, '')
    const lower = dir.toLowerCase()
    let s = dir === '' ? 0.2 : 0.1
    for (const v of variants) {
      if (v.length >= 2 && lower.includes(v)) s += 1
    }
    if (s > bestScore) {
      bestScore = s
      bestPath = p
    }
  }
  const subdir = bestPath.replace(/(?:^|\/)SKILL\.md$/i, '').replace(/^\/+|\/+$/g, '')
  return subdir || undefined
}

function inferInstallHint(
  cand: RawRepoCandidate,
  kind: DetectedKind,
  skillSubdir?: string,
): { installKind: InstallKind; installRef: string; installCommand?: string } {
  if (kind === 'skill') {
    const ref = skillSubdir ? `${cand.fullName}/${skillSubdir}` : cand.fullName
    return { installKind: 'skill', installRef: ref }
  }
  if (kind === 'mcp') {
    return { installKind: 'mcp-npx', installRef: cand.fullName }
  }
  if (kind === 'plugin') {
    return { installKind: 'plugin', installRef: cand.fullName }
  }
  return { installKind: 'repo', installRef: cand.fullName }
}

/**
 * Fuse multi-lane candidates with RRF + local fuzzy field scoring + category
 * alignment + noise suppression, returning top `limit` hits sorted descending.
 */
export function rankDiscoverCandidates(
  candidates: RawRepoCandidate[],
  plan: QueryPlan,
  limit: number,
): DiscoverHit[] {
  const targetKind: DiscoverKind = plan.inferredKind
  const scored: Array<{ rawScore: number; hit: DiscoverHit }> = []

  // Find max possible RRF to normalize RRF cleanly into [0, 1].
  const maxRrf = Math.max(
    0.05,
    ...candidates.map((c) =>
      c.laneHits.reduce((sum, lh) => sum + lh.weight / (RRF_K + lh.rank + 1), 0),
    ),
  )

  for (const cand of candidates) {
    const rrfRaw = cand.laneHits.reduce((sum, lh) => sum + lh.weight / (RRF_K + lh.rank + 1), 0)
    const rrfNorm = clamp(rrfRaw / maxRrf, 0, 1)

    const fieldMatch = computeFieldFuzzyScore(cand, plan.concepts)
    const classified = classifyCandidate(cand)
    const { kind, secondaryKinds, signals, confidence } = classified

    // Multi-lane consensus bonus (appeared in 2+ distinct lanes).
    const distinctLanes = new Set(cand.laneHits.map((h) => h.laneId)).size
    const multiLaneBonus = distinctLanes >= 3 ? 0.14 : distinctLanes === 2 ? 0.08 : 0

    // Category alignment: strongly reward matching the requested/inferred kind.
    let categoryDelta = 0
    if (targetKind !== 'all') {
      if (targetKind === 'project') {
        categoryDelta = kind === 'project' ? 0.08 : 0
      } else {
        const targetConf = confidence[targetKind]
        if (kind === targetKind) categoryDelta = 0.28 + Math.min(0.14, targetConf * 0.1)
        else if (secondaryKinds.includes(targetKind)) categoryDelta = 0.16
        else if (targetConf >= 0.3) categoryDelta = 0.04
        else categoryDelta = -0.34
      }
    }

    // Relevance-gated star bonus: high stars only boost genuinely relevant hits!
    const starNorm = clamp(Math.log10(Math.max(0, cand.stars) + 1) / 4.5, 0, 1)
    const relevanceGate = clamp((fieldMatch.score - 0.16) / 0.52, 0.06, 1)
    const categoryGate = categoryDelta < -0.1 ? 0.25 : 1.0
    const starBonus = starNorm * 0.24 * relevanceGate * categoryGate

    // Low-star / empty-repo dampening
    let qualityDelta = recencyBonus(cand.updatedAt)
    if (cand.archived) qualityDelta -= 0.35
    if (cand.stars === 0 && !signals.hasSkillMd) qualityDelta -= 0.14
    else if (cand.stars < 3 && !signals.hasSkillMd) qualityDelta -= 0.06
    if (!cand.description.trim()) qualityDelta -= 0.08
    if (signals.officialOrg && fieldMatch.score >= 0.4) qualityDelta += 0.12

    // Noise suppression (interview prep / ebook dumps / awesome lists for installable kinds)
    if (isNoiseRepo(cand)) qualityDelta -= 0.52
    if (
      isAwesomeList(cand) &&
      (targetKind === 'skill' || targetKind === 'mcp' || targetKind === 'plugin')
    ) {
      qualityDelta -= 0.2
    }

    // Direct repo query match always pins to top
    const directBoost =
      plan.directRepo && cand.fullName.toLowerCase() === plan.directRepo.toLowerCase() ? 1.5 : 0
    // Dedicated repos whose own name carries the user's core concept deserve a
    // decisive margin over broad frameworks that merely mention it in topics/README.
    const nameMatchBonus = fieldMatch.matchedName ? 0.14 : 0

    const rawScore =
      fieldMatch.score * 0.54 +
      rrfNorm * 0.26 +
      multiLaneBonus +
      nameMatchBonus +
      categoryDelta +
      starBonus +
      qualityDelta +
      directBoost

    const matchReasons: string[] = []
    if (directBoost > 0) matchReasons.push('精准仓库直达')
    if (fieldMatch.matchedName) matchReasons.push('仓库名匹配')
    if (signals.hasSkillMd) matchReasons.push('含 SKILL.md')
    if (kind === 'mcp' && signals.mcpHints.length > 0) matchReasons.push('MCP 标识')
    if (kind === 'plugin' && signals.pluginHints.length > 0) matchReasons.push('插件结构')
    if (signals.officialOrg) matchReasons.push('官方/核心组织')
    if (distinctLanes >= 2) matchReasons.push(`${distinctLanes} 路命中`)
    if (fieldMatch.matchedTopic && matchReasons.length < 4) matchReasons.push('Topic 命中')
    if (fieldMatch.matchedDesc && matchReasons.length < 3) matchReasons.push('描述匹配')

    const skillSubdir =
      kind === 'skill' ? deriveSkillSubdir(signals.skillPaths, plan.concepts) : undefined
    const install = inferInstallHint(cand, kind, skillSubdir)

    const hit: DiscoverHit = {
      fullName: cand.fullName,
      owner: cand.owner,
      repo: cand.repo,
      url: cand.url,
      description: cand.description,
      kind,
      secondaryKinds,
      score: Math.round(clamp((rawScore + 0.2) / 1.35, 0.01, 1) * 100),
      stars: cand.stars,
      forks: cand.forks,
      language: cand.language,
      license: cand.license,
      updatedAt: cand.updatedAt,
      defaultBranch: cand.defaultBranch,
      matchReasons: matchReasons.slice(0, 4),
      signals,
      installRef: install.installRef,
      installKind: install.installKind,
      ...(install.installCommand ? { installCommand: install.installCommand } : {}),
      ...(skillSubdir ? { skillSubdir } : {}),
    }

    scored.push({ rawScore, hit })
  }

  scored.sort((a, b) => b.rawScore - a.rawScore || b.hit.stars - a.hit.stars)

  // Rescale displayed 0..100 scores smoothly relative to the top score while preserving absolute floor.
  const topRaw = scored[0]?.rawScore ?? 1
  return scored.slice(0, limit).map(({ rawScore, hit }) => ({
    ...hit,
    score:
      topRaw > 0.2 ? Math.round(clamp((rawScore / Math.max(topRaw, 0.95)) * 98, 5, 99)) : hit.score,
  }))
}
