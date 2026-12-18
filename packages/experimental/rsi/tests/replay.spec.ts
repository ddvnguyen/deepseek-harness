import { describe, it, expect } from 'vitest'
import { aggregateResults } from '../src/replay.js'
import type { EvaluateResult } from '../src/types.js'

function result(taskId: string, passed: boolean, repeatReminders = 0): EvaluateResult {
  return {
    taskId,
    passed,
    metrics: {
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      steps: 5,
      compactions: 0,
      tokensFreedByCompaction: 0,
      repeatReminders,
      durationMs: 1000,
      stepDetails: [],
      compactionDetails: [],
    },
    telemetryPath: '/mnt/workspace/tmp/rsi-eval/telemetry/task.ndjson',
    sessionPath: '/mnt/workspace/tmp/rsi-eval/dsh-home/sessions/key/session/session.jsonl.zstd',
  }
}

describe('replay', () => {
  describe('aggregateResults', () => {
    it('aggregates empty results', () => {
      const aggregate = aggregateResults([])
      expect(aggregate.totalTasks).toBe(0)
      expect(aggregate.passedTasks).toBe(0)
      expect(aggregate.failedTasks).toBe(0)
      expect(aggregate.passRate).toBe(0)
      expect(aggregate.totalPromptTokens).toBe(0)
      expect(aggregate.totalCompletionTokens).toBe(0)
      expect(aggregate.totalTokens).toBe(0)
      expect(aggregate.totalSteps).toBe(0)
      expect(aggregate.totalCompactions).toBe(0)
      expect(aggregate.totalRepeatReminders).toBe(0)
      expect(aggregate.totalDurationMs).toBe(0)
    })

    it('aggregates single passed result', () => {
      const aggregate = aggregateResults([result('task-1', true, 2)])
      expect(aggregate.totalTasks).toBe(1)
      expect(aggregate.passedTasks).toBe(1)
      expect(aggregate.failedTasks).toBe(0)
      expect(aggregate.passRate).toBe(1)
      expect(aggregate.totalPromptTokens).toBe(100)
      expect(aggregate.totalCompletionTokens).toBe(50)
      expect(aggregate.totalTokens).toBe(150)
      expect(aggregate.totalSteps).toBe(5)
      expect(aggregate.totalRepeatReminders).toBe(2)
      expect(aggregate.totalDurationMs).toBe(1000)
    })

    it('aggregates mixed pass/fail results', () => {
      const aggregate = aggregateResults([result('task-1', true, 1), result('task-2', false, 3)])
      expect(aggregate.totalTasks).toBe(2)
      expect(aggregate.passedTasks).toBe(1)
      expect(aggregate.failedTasks).toBe(1)
      expect(aggregate.passRate).toBe(0.5)
      expect(aggregate.totalRepeatReminders).toBe(4)
      expect(aggregate.byTask.get('task-1')?.passed).toBe(true)
      expect(aggregate.byTask.get('task-2')?.passed).toBe(false)
    })
  })
})
