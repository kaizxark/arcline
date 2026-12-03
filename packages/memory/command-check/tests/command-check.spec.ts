import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CommandId } from '@deepseek-ai/dsh-commands/brand'
import type { CommandDefinition, CommandResult } from '@deepseek-ai/dsh-commands'
import * as memoryEmbedder from '@deepseek-ai/dsh-memory-embedder'
import * as memorySqlite from '@deepseek-ai/dsh-memory-sqlite'
import * as commandCheck from '../src/index.ts'

describe('command-check', () => {
  it('registers /check and returns status or retrieved Cold Memory records', async () => {
    const ctx = new Context()
    let registered: CommandDefinition | undefined

    ctx.provide('commands')
    ctx.set('commands', {
      register: (def: CommandDefinition) => {
        registered = def
        return () => { registered = undefined }
      },
    } as never)

    await ctx.plugin(memoryEmbedder, { mode: 'local-hash', dimensions: 64 })
    await ctx.plugin(memorySqlite, { path: ':memory:' })
    await ctx.plugin(commandCheck, {})

    expect(registered?.name).toBe('check')

    await ctx.memory.ingest({
      sourceKind: 'document',
      title: 'KSCST Architecture Spec',
      chunks: [{
        chunkIndex: 0,
        content: 'ARCLine uses Hot, Warm, and Cold memory tiers with hybrid BM25 and semantic retrieval.',
        summary: 'ARCLine three-tier memory architecture',
        keywords: 'arcline hot warm cold bm25 semantic',
        tokenCount: 18,
      }],
    })

    const invoke = (rawInput: string): Promise<CommandResult> =>
      registered!.handler({
        commandId: CommandId('cmd-1'),
        rawInput,
        signal: new AbortController().signal,
        agent: {} as never,
      } as never)

    const statusRes = await invoke('')
    expect(statusRes.kind).toBe('success')
    if (statusRes.kind === 'success') {
      expect(statusRes.text).toContain('Cold Chunks: 1')
    }

    const queryRes = await invoke('three-tier memory bm25')
    expect(queryRes.kind).toBe('success')
    if (queryRes.kind === 'success') {
      expect(queryRes.text).toContain('KSCST Architecture Spec')
      expect(queryRes.text).toContain('Hot, Warm, and Cold memory tiers')
    }

    await ctx.fiber.dispose()
  })
})
