/** Bundled a2ui-ui skill owned by the experimental a2ui_render plugin. */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'

const DESCRIPTION = 'Build interactive UI cards, forms, and evidence reports in the chat client with the A2UI v1.0 trusted catalog. Use when presenting structured results, ac-evidence-report style acceptance tables, or forms/controls whose submissions steer the session.'

/**
 * Register the a2ui-ui skill without adding a model tool or a system-prompt section.
 * @param ctx - Owning plugin context with the skill registry.
 */
export function registerA2uiSkill(ctx: Context): void {
  const candidate: SkillCandidate = {
    name: 'a2ui-ui',
    description: DESCRIPTION,
    invocation: { modelInvocable: true, userInvocable: false },
    provider: 'dsh-a2ui',
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    locator: null,
  }
  ctx.skills.registerProvider(() => ({
    name: candidate.provider,
    list: () => Promise.resolve([candidate]),
    async get(_candidate, { signal }) {
      const content = await readFile(new URL('../skills/a2ui-ui.md', import.meta.url), { encoding: 'utf8', signal })
      signal?.throwIfAborted()
      const { rank: _rank, locator: _locator, ...entry } = candidate
      return { ...entry, content }
    },
  }))
}
