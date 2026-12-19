/**
 * Prune-set tests for Stage 2B.
 */

import { describe, it, expect } from 'vitest'
import { shouldTestPruning, testPruneItem, addToPruneSet, removePrunedItems, type PruneItem, type PruneSet } from '../src/prune-set.js'

describe('shouldTestPruning', () => {
  it('returns true when round interval reached', () => {
    const prune_set: PruneSet = {
      items: [],
      last_prune_round: 0,
      prune_interval: 5,
    }

    expect(shouldTestPruning(prune_set, 5)).toBe(true)
    expect(shouldTestPruning(prune_set, 4)).toBe(false)
  })
})

describe('testPruneItem', () => {
  it('returns success when pruned score is good enough', async () => {
    const item: PruneItem = {
      id: 'test-item',
      type: 'agents_md_line',
      content: 'Some AGENTS.md line',
      added_at: '2026-12-12T00:00:00Z',
      added_round: 1,
      prune_tested: false,
    }

    const evaluate = async () => ({ score: 0.85, tokens: 150 })

    const result = await testPruneItem(item, 0.8, 0.1, evaluate)

    expect(result.success).toBe(true)
    expect(result.s_pruned).toBe(0.85)
  })

  it('returns failure when pruned score is too low', async () => {
    const item: PruneItem = {
      id: 'test-item',
      type: 'skill',
      content: 'Some skill',
      added_at: '2026-12-12T00:00:00Z',
      added_round: 1,
      prune_tested: false,
    }

    const evaluate = async () => ({ score: 0.6, tokens: 150 })

    const result = await testPruneItem(item, 0.8, 0.1, evaluate)

    expect(result.success).toBe(false)
    expect(result.s_pruned).toBe(0.6)
  })
})

describe('addToPruneSet', () => {
  it('adds item to prune set', () => {
    const prune_set: PruneSet = {
      items: [],
      last_prune_round: 0,
      prune_interval: 5,
    }

    const item: PruneItem = {
      id: 'test-item',
      type: 'patch_override',
      content: 'Some patch',
      added_at: '2026-12-12T00:00:00Z',
      added_round: 1,
      prune_tested: false,
    }

    addToPruneSet(prune_set, item)

    expect(prune_set.items).toHaveLength(1)
    expect(prune_set.items[0]!.id).toBe('test-item')
  })
})

describe('removePrunedItems', () => {
  it('removes successfully pruned items', () => {
    const prune_set: PruneSet = {
      items: [
        {
          id: 'item-1',
          type: 'agents_md_line',
          content: 'Line 1',
          added_at: '2026-12-12T00:00:00Z',
          added_round: 1,
          prune_tested: true,
          prune_success: true,
        },
        {
          id: 'item-2',
          type: 'skill',
          content: 'Skill 1',
          added_at: '2026-12-12T00:00:00Z',
          added_round: 1,
          prune_tested: true,
          prune_success: false,
        },
      ],
      last_prune_round: 0,
      prune_interval: 5,
    }

    const results = [
      {
        item: prune_set.items[0]!,
        s_pruned: 0.85,
        c_pruned: 150,
        success: true,
        reason: 'good',
      },
      {
        item: prune_set.items[1]!,
        s_pruned: 0.6,
        c_pruned: 150,
        success: false,
        reason: 'bad',
      },
    ]

    const removed = removePrunedItems(prune_set, results)

    expect(removed).toBe(1)
    expect(prune_set.items).toHaveLength(1)
    expect(prune_set.items[0]!.id).toBe('item-2')
  })
})
