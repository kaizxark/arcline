import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import * as memoryEmbedder from '@deepseek-ai/dsh-memory-embedder'
import * as memorySqlite from '../src/index.ts'

describe('memory-sqlite', () => {
  it('stores Cold chunks + Warm indexes and retrieves via hybrid BM25 + Vector RRF within token budget', async () => {
    const ctx = new Context()
    await ctx.plugin(memoryEmbedder, { mode: 'local-hash', dimensions: 128 })
    await ctx.plugin(memorySqlite, { path: ':memory:', defaultMaxTokens: 100 })

    const sessionId = SessionId('sess-test-1')
    const sourceId = await ctx.memory.ingest({
      sourceKind: 'session',
      sessionId,
      title: 'Auth bug investigation',
      chunks: [
        {
          chunkIndex: 0,
          content: 'PostgreSQL connection pool exhausted with ECONNREFUSED on port 5432 in auth-service.',
          summary: 'PostgreSQL pool exhaustion error on port 5432',
          keywords: 'postgresql connection pool ECONNREFUSED 5432 auth-service',
          tokenCount: 25,
          seqStart: SessionSeq(1),
          seqEnd: SessionSeq(4),
        },
        {
          chunkIndex: 1,
          content: 'Updated CSS grid layout for the sidebar navigation menu and dark mode toggle.',
          summary: 'Sidebar CSS grid and dark mode styling',
          keywords: 'css grid sidebar navigation dark mode',
          tokenCount: 20,
          seqStart: SessionSeq(5),
          seqEnd: SessionSeq(8),
        },
      ],
    })

    const stats = await ctx.memory.stats()
    expect(stats.totalSources).toBe(1)
    expect(stats.totalColdChunks).toBe(2)
    expect(stats.totalWarmEntries).toBe(2)

    const result = await ctx.memory.retrieve({ query: 'PostgreSQL 5432 connection error', sessionId }, 50)
    expect(result.hits.length).toBeGreaterThanOrEqual(1)
    expect(result.hits[0]!.sourceId).toBe(sourceId)
    expect(result.hits[0]!.content).toContain('ECONNREFUSED')
    expect(result.totalTokensInjected).toBeLessThanOrEqual(50)

    const cold = await ctx.memory.getColdChunk(result.hits[0]!.chunkId)
    expect(cold?.content).toContain('PostgreSQL')

    const deleted = await ctx.memory.deleteSession(sessionId)
    expect(deleted).toBe(2)

    await ctx.fiber.dispose()
  })
})
