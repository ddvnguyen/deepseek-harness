import { describe, it, expect } from 'vitest'
import { aggregateResults } from '../src/replay.js'
import type { EvaluateResult } from '../src/types.js'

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
      expect(aggregate.totalDurationMs).toBe(0)
    })

    it('aggregates single passed result', () => {
      const results: EvaluateResult[] = [
        {
          taskId: 'task-1',
          passed: true,
          metrics: {
            promptTokens: 100,
            completionTokens: 50,
            totalTokens: 150,
            steps: 5,
            compactions: 0,
            tokensFreedByCompaction: 0,
            durationMs: 1000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry.ndjson',
          sessionPath: '/path/to/session.jsonl',
        },
      ]

      const aggregate = aggregateResults(results)
      expect(aggregate.totalTasks).toBe(1)
      expect(aggregate.passedTasks).toBe(1)
      expect(aggregate.failedTasks).toBe(0)
      expect(aggregate.passRate).toBe(1)
      expect(aggregate.totalPromptTokens).toBe(100)
      expect(aggregate.totalCompletionTokens).toBe(50)
      expect(aggregate.totalTokens).toBe(150)
      expect(aggregate.totalSteps).toBe(5)
      expect(aggregate.totalDurationMs).toBe(1000)
    })

    it('aggregates mixed pass/fail results', () => {
      const results: EvaluateResult[] = [
        {
          taskId: 'task-1',
          passed: true,
          metrics: {
            promptTokens: 100,
            completionTokens: 50,
            totalTokens: 150,
            steps: 5,
            compactions: 0,
            tokensFreedByCompaction: 0,
            durationMs: 1000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry1.ndjson',
          sessionPath: '/path/to/session1.jsonl',
        },
        {
          taskId: 'task-2',
          passed: false,
          metrics: {
            promptTokens: 200,
            completionTokens: 100,
            totalTokens: 300,
            steps: 10,
            compactions: 1,
            tokensFreedByCompaction: 50,
            durationMs: 2000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry2.ndjson',
          sessionPath: '/path/to/session2.jsonl',
          error: 'Task failed',
        },
      ]

      const aggregate = aggregateResults(results)
      expect(aggregate.totalTasks).toBe(2)
      expect(aggregate.passedTasks).toBe(1)
      expect(aggregate.failedTasks).toBe(1)
      expect(aggregate.passRate).toBe(0.5)
      expect(aggregate.totalPromptTokens).toBe(300)
      expect(aggregate.totalCompletionTokens).toBe(150)
      expect(aggregate.totalTokens).toBe(450)
      expect(aggregate.totalSteps).toBe(15)
      expect(aggregate.totalCompactions).toBe(1)
      expect(aggregate.totalDurationMs).toBe(3000)
    })

    it('builds byTask map correctly', () => {
      const results: EvaluateResult[] = [
        {
          taskId: 'task-1',
          passed: true,
          metrics: {
            promptTokens: 100,
            completionTokens: 50,
            totalTokens: 150,
            steps: 5,
            compactions: 0,
            tokensFreedByCompaction: 0,
            durationMs: 1000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry1.ndjson',
          sessionPath: '/path/to/session1.jsonl',
        },
        {
          taskId: 'task-2',
          passed: false,
          metrics: {
            promptTokens: 200,
            completionTokens: 100,
            totalTokens: 300,
            steps: 10,
            compactions: 1,
            tokensFreedByCompaction: 50,
            durationMs: 2000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry2.ndjson',
          sessionPath: '/path/to/session2.jsonl',
        },
      ]

      const aggregate = aggregateResults(results)
      expect(aggregate.byTask.size).toBe(2)
      expect(aggregate.byTask.get('task-1')).toBe(results[0])
      expect(aggregate.byTask.get('task-2')).toBe(results[1])
    })

    it('handles tasks with same id (last wins in map)', () => {
      const results: EvaluateResult[] = [
        {
          taskId: 'task-1',
          passed: true,
          metrics: {
            promptTokens: 100,
            completionTokens: 50,
            totalTokens: 150,
            steps: 5,
            compactions: 0,
            tokensFreedByCompaction: 0,
            durationMs: 1000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry1.ndjson',
          sessionPath: '/path/to/session1.jsonl',
        },
        {
          taskId: 'task-1',
          passed: false,
          metrics: {
            promptTokens: 200,
            completionTokens: 100,
            totalTokens: 300,
            steps: 10,
            compactions: 1,
            tokensFreedByCompaction: 50,
            durationMs: 2000,
            stepDetails: [],
            compactionDetails: [],
          },
          telemetryPath: '/path/to/telemetry2.ndjson',
          sessionPath: '/path/to/session2.jsonl',
        },
      ]

      const aggregate = aggregateResults(results)
      expect(aggregate.totalTasks).toBe(2)
      expect(aggregate.passedTasks).toBe(1)
      expect(aggregate.failedTasks).toBe(1)
      expect(aggregate.byTask.size).toBe(1)
      expect(aggregate.byTask.get('task-1')?.passed).toBe(false)
    })
  })
})
