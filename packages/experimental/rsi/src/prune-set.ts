/**
 * Prune set (B_t) management for RRSI Stage 2B.
 *
 * Periodically tests removing prior AGENTS.md lines, skills, or --patch overrides.
 * A removal is kept if S_pruned >= S* - delta (the pruned harness is still good enough).
 * This prevents harness bloat from accumulated patches.
 */

/**
 * A prunable item in the harness configuration.
 */
export interface PruneItem {
  /** Unique identifier. */
  id: string
  /** Type of item: 'agents_md_line', 'skill', 'patch_override'. */
  type: 'agents_md_line' | 'skill' | 'patch_override'
  /** Content or path of the item. */
  content: string
  /** When this item was added (timestamp). */
  added_at: string
  /** Round when this item was added. */
  added_round: number
  /** Whether this item has been tested for pruning. */
  prune_tested: boolean
  /** Whether pruning this item was successful (kept the pruned version). */
  prune_success?: boolean
}

/**
 * Prune set state.
 */
export interface PruneSet {
  /** Items in the prune set. */
  items: PruneItem[]
  /** Last time pruning was tested (round number). */
  last_prune_round: number
  /** Round interval for testing (default 5). */
  prune_interval: number
}

/**
 * Result of testing one prune item.
 */
export interface PruneTestResult {
  /** Item that was tested. */
  item: PruneItem
  /** Score without this item (S_pruned). */
  s_pruned: number
  /** Token cost without this item. */
  c_pruned: number
  /** Whether pruning was successful (S_pruned >= S* - delta). */
  success: boolean
  /** Reason for success/failure. */
  reason: string
}

/**
 * Options for prune testing.
 */
export interface PruneTestOptions {
  /** Prune set. */
  prune_set: PruneSet
  /** Baseline score S*. */
  s_star: number
  /** Noise floor delta. */
  delta: number
  /** Current round. */
  current_round: number
  /** Evaluate function to test pruned harness. */
  evaluate: (specWithoutItem: PruneItem) => Promise<{ score: number; tokens: number }>
}

/**
 * Test whether prune set should be evaluated this round.
 *
 * @param prune_set - Current prune set.
 * @param current_round - Current round number.
 * @returns Whether to test pruning this round.
 */
export function shouldTestPruning(prune_set: PruneSet, current_round: number): boolean {
  return current_round - prune_set.last_prune_round >= prune_set.prune_interval
}

/**
 * Test one item for pruning.
 *
 * @param item - Item to test.
 * @param s_star - Baseline score.
 * @param delta - Noise floor.
 * @param evaluate - Evaluation function.
 * @returns Prune test result.
 */
export async function testPruneItem(
  item: PruneItem,
  s_star: number,
  delta: number,
  evaluate: (specWithoutItem: PruneItem) => Promise<{ score: number; tokens: number }>,
): Promise<PruneTestResult> {
  try {
    const result = await evaluate(item)
    const s_pruned = result.score
    const c_pruned = result.tokens

    // Pruning is successful if the pruned harness is still good enough
    const success = s_pruned >= s_star - delta

    return {
      item: { ...item, prune_tested: true, prune_success: success },
      s_pruned,
      c_pruned,
      success,
      reason: success
        ? `S_pruned ${s_pruned} >= S* ${s_star} - delta ${delta}`
        : `S_pruned ${s_pruned} < S* ${s_star} - delta ${delta}`,
    }
  } catch (err) {
    return {
      item: { ...item, prune_tested: true, prune_success: false },
      s_pruned: 0,
      c_pruned: 0,
      success: false,
      reason: `evaluation failed: ${String(err)}`,
    }
  }
}

/**
 * Test all items in the prune set.
 *
 * @param options - Prune test options.
 * @returns Array of prune test results.
 */
export async function testPruneSet(options: PruneTestOptions): Promise<PruneTestResult[]> {
  const { prune_set, s_star, delta, evaluate } = options
  const results: PruneTestResult[] = []

  for (const item of prune_set.items) {
    const result = await testPruneItem(item, s_star, delta, evaluate)
    results.push(result)
  }

  return results
}

/**
 * Add an item to the prune set.
 *
 * @param prune_set - Prune set to modify.
 * @param item - Item to add.
 */
export function addToPruneSet(prune_set: PruneSet, item: PruneItem): void {
  prune_set.items.push(item)
}

/**
 * Remove successfully pruned items from the prune set.
 *
 * @param prune_set - Prune set to modify.
 * @param results - Prune test results.
 * @returns Number of items removed.
 */
export function removePrunedItems(prune_set: PruneSet, results: PruneTestResult[]): number {
  const successfulIds = new Set(
    results.filter(r => r.success).map(r => r.item.id),
  )

  const before = prune_set.items.length
  prune_set.items = prune_set.items.filter(item => !successfulIds.has(item.id))
  return before - prune_set.items.length
}
