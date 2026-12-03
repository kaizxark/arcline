import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as memoryEmbedder from '@deepseek-ai/dsh-memory-embedder'
import * as memorySqlite from '@deepseek-ai/dsh-memory-sqlite'
import * as memoryIngestor from '@deepseek-ai/dsh-memory-ingestor'
import * as toolMemory from '../src/index.ts'

describe('tool-memory', () => {
  it('registers memory_retrieve and memory_store and retrieves stored notes', async () => {
    const ctx = new Context()
    const registeredTools = new Map<string, { execute: (args: Record<string, unknown>) => Promise<string> }>()
    const sections: Array<{ name: string; text: string }> = []

    ctx.provide('tools')
    ctx.set('tools', {
      register: (def: { name: string; execute: (args: Record<string, unknown>) => Promise<string> }) => {
        registeredTools.set(def.name, def)
        return () => { registeredTools.delete(def.name) }
      },
    } as never)

    ctx.provide('systemPrompt')
    ctx.set('systemPrompt', {
      getSectionOrder: () => 2300,
      section: (s: { name: string; text: string }) => {
        sections.push(s)
        return () => {}
      },
    } as never)

    await ctx.plugin(memoryEmbedder, { mode: 'local-hash', dimensions: 128 })
    await ctx.plugin(memorySqlite, { path: ':memory:' })
    await ctx.plugin(memoryIngestor, { autoIngestTurns: false })
    await ctx.plugin(toolMemory, { autoRetrievePreStep: false })

    expect(registeredTools.has('memory_retrieve')).toBe(true)
    expect(registeredTools.has('memory_store')).toBe(true)
    expect(sections.some((s) => s.name === 'tool:memory')).toBe(true)

    const storeOut = await registeredTools.get('memory_store')!.execute({
      title: 'API Rate Limit Decision',
      content: 'Set token bucket rate limit to 120 requests per minute on /v1/chat/completions.',
    })
    expect(storeOut).toContain('Stored in Cold + Warm memory')

    const retrieveOut = await registeredTools.get('memory_retrieve')!.execute({
      query: 'token bucket rate limit completions',
    })
    expect(retrieveOut).toContain('120 requests per minute')

    await ctx.fiber.dispose()
  })
})
