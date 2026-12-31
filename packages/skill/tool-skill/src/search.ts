/**
 * Skill catalog free-text discovery: BM25-style ranking for `skill({ query })`.
 * Internal module for the `tool-skill` plugin entry; same-package tests import
 * this module directly so the plugin entry exports only what the Loader loads.
 * @module
 */

import type { SkillSummary } from '@deepseek-ai/dsh-skill'

/** Locale-independent name order. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/** Default result cap for `skill({ query })` discovery. */
export const DEFAULT_CATALOG_SEARCH_LIMIT = 8
/** Hard result cap for `skill({ query })` discovery; bounds one discovery round-trip. */
export const CATALOG_SEARCH_MAX_LIMIT = 50

/** Split free text into lowercase alphanumeric query tokens. */
function tokenize(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/g).filter(token => token.length > 0)
}

/**
 * Rank skill summaries against a free-text query: exact name-token matches
 * weigh 3, description-token matches weigh 1, with a half-weight substring
 * fallback so prefixes and compounds still match. Zero-score entries never
 * return; ties break by name so repeated queries are stable.
 * @param skills - the model-invocable skill summaries to rank.
 * @param query - the free-text query; blank queries return no results.
 * @param limit - the maximum results; defaults to {@link DEFAULT_CATALOG_SEARCH_LIMIT}.
 * @returns ranked `{ name, description }` rows, at most `limit`.
 */
export function searchSkillCatalog(
  skills: readonly Pick<SkillSummary, 'name' | 'description'>[],
  query: string,
  limit: number = DEFAULT_CATALOG_SEARCH_LIMIT,
): { name: string; description: string }[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > CATALOG_SEARCH_MAX_LIMIT) {
    throw /* plain-error: configuration and argument bound check. */ new Error(`skill search limit must be an integer between 1 and ${CATALOG_SEARCH_MAX_LIMIT}`)
  }
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0) return []
  return skills
    .map((skill) => {
      const nameTokens = new Set(tokenize(skill.name))
      const descriptionTokens = new Set(tokenize(skill.description))
      const name = skill.name.toLowerCase()
      const description = skill.description.toLowerCase()
      let score = 0
      for (const term of terms) {
        if (nameTokens.has(term)) score += 3
        else if (name.includes(term)) score += 1.5
        if (descriptionTokens.has(term)) score += 1
        else if (description.includes(term)) score += 0.5
      }
      return { skill, score }
    })
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score || compareCodeUnits(a.skill.name, b.skill.name))
    .slice(0, limit)
    .map(candidate => ({ name: candidate.skill.name, description: candidate.skill.description }))
}
