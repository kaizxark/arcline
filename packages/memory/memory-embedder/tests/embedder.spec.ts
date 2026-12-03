import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as memoryEmbedder from '../src/index.ts'

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!
  return dot
}

describe('memory-embedder', () => {
  it('registers ctx.embeddings and produces normalized vectors with local-hash', async () => {
    const ctx = new Context()
    await ctx.plugin(memoryEmbedder, { mode: 'local-hash', dimensions: 128 })

    const [v1, v2, v3] = await ctx.embeddings.embed([
      'SQLite database connection timeout error',
      'SQLite database timeout during connection',
      'Kubernetes pod scheduling yaml manifest',
    ])

    expect(v1).toHaveLength(128)
    expect(cosine(v1!, v1!)).toBeCloseTo(1, 5)
    expect(cosine(v1!, v2!)).toBeGreaterThan(cosine(v1!, v3!))

    await ctx.fiber.dispose()
  })

  it('falls back to local-hash when HTTP endpoint is unreachable', async () => {
    const ctx = new Context()
    await ctx.plugin(memoryEmbedder, {
      mode: 'ollama',
      endpoint: 'http://127.0.0.1:1',
      timeoutMs: 500,
      fallbackToLocal: true,
      dimensions: 64,
    })

    const [vec] = await ctx.embeddings.embed(['fallback test'])
    expect(vec).toHaveLength(64)
    expect(cosine(vec!, vec!)).toBeCloseTo(1, 5)

    await ctx.fiber.dispose()
  })
})
