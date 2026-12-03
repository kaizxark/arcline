import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as memoryEmbedder from '@deepseek-ai/dsh-memory-embedder'
import * as memorySqlite from '@deepseek-ai/dsh-memory-sqlite'
import * as memoryIngestor from '../src/index.ts'
import { chunkText, extractWarmSummary, ingestDocumentText } from '../src/index.ts'

describe('memory-ingestor', () => {
  it('chunks long text with overlap and extracts extractive Warm summaries', () => {
    const para = 'Redis cache invalidation failed because the TTL was set to zero on session keys. '
    const longText = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}: ${para}`).join('\n\n')

    const chunks = chunkText(longText, 120, 24)
    expect(chunks.length).toBeGreaterThan(2)

    const { summary, keywords } = extractWarmSummary(chunks[0]!)
    expect(summary.length).toBeGreaterThan(10)
    expect(keywords).toContain('redis')
  })

  it('ingests full documents into Cold + Warm memory and retrieves them', async () => {
    const ctx = new Context()
    await ctx.plugin(memoryEmbedder, { mode: 'local-hash', dimensions: 128 })
    await ctx.plugin(memorySqlite, { path: ':memory:' })
    await ctx.plugin(memoryIngestor, { autoIngestTurns: false })

    await ingestDocumentText(ctx, {
      title: 'Deployment Runbook',
      content:
        'To rotate the JWT signing key in production, update the KUBE_SECRET_JWT_KEY environment variable and restart the auth-gateway pods.',
    })

    const res = await ctx.memory.retrieve({ query: 'rotate JWT signing key auth-gateway' }, 500)
    expect(res.hits.length).toBe(1)
    expect(res.hits[0]!.content).toContain('KUBE_SECRET_JWT_KEY')

    await ctx.fiber.dispose()
  })
})
