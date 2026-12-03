/**
 * Model-facing external memory tools (`memory_retrieve`, `memory_store`) and
 * adaptive `agent/pre-step` retrieval gate for resource-constrained LLMs.
 * @module @deepseek-ai/dsh-tool-memory
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { MessageId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { memoryRetrievalSource, type MemorySearchMode } from '@deepseek-ai/dsh-memory'
import { estimateTokens, extractWarmSummary } from '@deepseek-ai/dsh-memory-ingestor'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Deployment configuration for `tool-memory`. */
export interface ToolMemoryConfig {
  /** Enable automatic pre-step memory injection on step 0 for small/constrained LLMs. Defaults to `true`. */
  autoRetrievePreStep?: boolean
  /** Minimum RRF score required for automatic pre-step injection. Defaults to `0.015`. */
  autoRetrieveMinScore?: number
  /** Maximum tokens injected automatically on pre-step. Defaults to `800`. */
  autoRetrieveBudgetTokens?: number
  /** Maximum tokens returned by an explicit `memory_retrieve` tool call. Defaults to `1500`. */
  toolMaxTokens?: number
  /** Top-K hits returned per retrieval. Defaults to `4`. */
  defaultTopK?: number
}

/** Schemastery schema for `tool-memory` configuration. */
export const Config: z<ToolMemoryConfig> = z.object({
  autoRetrievePreStep: z.boolean().default(true),
  autoRetrieveMinScore: z.number().min(0).default(0.015),
  autoRetrieveBudgetTokens: z.number().step(1).min(64).max(16384).default(800),
  toolMaxTokens: z.number().step(1).min(64).max(32768).default(1500),
  defaultTopK: z.number().step(1).min(1).max(20).default(4),
})

interface ResolvedToolMemoryConfig {
  readonly autoRetrievePreStep: boolean
  readonly autoRetrieveMinScore: number
  readonly autoRetrieveBudgetTokens: number
  readonly toolMaxTokens: number
  readonly defaultTopK: number
}

function resolveConfig(config: ToolMemoryConfig): ResolvedToolMemoryConfig {
  return {
    autoRetrievePreStep: config.autoRetrievePreStep ?? true,
    autoRetrieveMinScore: config.autoRetrieveMinScore ?? 0.015,
    autoRetrieveBudgetTokens: config.autoRetrieveBudgetTokens ?? 800,
    toolMaxTokens: config.toolMaxTokens ?? 1500,
    defaultTopK: config.defaultTopK ?? 4,
  }
}

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

const PROMPT_TEXT =
  'You have access to ARCline External Memory (Warm + Cold tiers). When prior conversation details, '
  + 'earlier decisions, or ingested document facts are missing from your active context, call `memory_retrieve` '
  + 'with a concise search query instead of guessing. Use `memory_store` to persist important facts or decisions.'

function extractUserText(messages: readonly UserMessage[]): string {
  const parts: string[] = []
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      parts.push(msg.content)
      continue
    }
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (typeof block === 'object' && block !== null && block.type === 'text' && typeof block.text === 'string') {
          parts.push(block.text)
        }
      }
    }
  }
  return parts.join('\n').trim()
}

/** Cordis plugin name. */
export const name = 'tool-memory'

/** Required sibling services. */
export const inject = ['tools', 'systemPrompt', 'memory']

/**
 * Register `memory_retrieve`, `memory_store`, system prompt guidance, and
 * optional `agent/pre-step` adaptive auto-retrieval.
 * @param ctx - Cordis plugin context.
 * @param config - tool-memory configuration.
 */
export function apply(ctx: Context, config: ToolMemoryConfig = {}): void {
  const resolved = resolveConfig(config)

  ctx.systemPrompt.section({
    name: 'tool:memory',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SESSION_QUERY') + 10,
    text: PROMPT_TEXT,
  })

  ctx.tools.register(defineTool({
    name: 'memory_retrieve',
    description: 'Search Warm Memory (hybrid BM25 + semantic) and retrieve original Cold Memory records within context budget.',
    parameters: {
      query: { type: 'string', required: true, description: 'Focused search query for historical context or documents.' },
      mode: {
        type: 'string',
        enum: ['hybrid', 'bm25', 'vector'],
        description: 'Retrieval mode (default: hybrid).',
      },
      maxTokens: {
        type: 'integer',
        description: 'Maximum tokens of Cold Memory to return.',
      },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      kind: 'search',
      title: 'Retrieve external memory',
      rawInput: String(args.query ?? ''),
    }),
    execute: async (args) => {
      const query = String(args.query ?? '').trim()
      if (query.length === 0) return 'Empty query.'
      const budget = typeof args.maxTokens === 'number' && args.maxTokens > 0
        ? Math.min(args.maxTokens, resolved.toolMaxTokens)
        : resolved.toolMaxTokens
      const mode = (args.mode as MemorySearchMode | undefined) ?? 'hybrid'

      const result = await ctx.memory.retrieve(
        { query, mode, topK: resolved.defaultTopK },
        budget,
      )
      if (result.hits.length === 0) {
        return `No relevant external memory found for "${query}".`
      }
      const header = `Retrieved ${result.hits.length} Cold Memory chunk(s) (${result.totalTokensInjected}/${result.budgetTokens} tokens, ${result.durationMs}ms):`
      return `${header}\n\n${ctx.memory.formatHitsForContext(result.hits)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'memory_store',
    description: 'Persist an important fact, decision, or note directly into ARCline Cold + Warm external memory.',
    parameters: {
      title: { type: 'string', required: true, description: 'Short descriptive title for the memory note.' },
      content: { type: 'string', required: true, description: 'Exact details to preserve in Cold Memory.' },
    },
    output: TEXT_OUTPUT,
    presentCall: (args) => ({
      card: 'generic',
      kind: 'other',
      title: `Store memory: ${String(args.title ?? '')}`,
      rawInput: String(args.content ?? ''),
    }),
    execute: async (args) => {
      const title = String(args.title ?? '').trim()
      const content = String(args.content ?? '').trim()
      if (title.length === 0 || content.length === 0) {
        return 'Both title and content are required.'
      }
      const { summary, keywords } = extractWarmSummary(content)
      const sourceId = await ctx.memory.ingest({
        sourceKind: 'note',
        title,
        chunks: [{
          chunkIndex: 0,
          content,
          summary,
          keywords,
          tokenCount: estimateTokens(content),
        }],
      })
      return `Stored in Cold + Warm memory (sourceId=${sourceId}).`
    },
  }))

  if (resolved.autoRetrievePreStep) {
    ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.step !== 0 || payload.messages.length === 0) {
        return next()
      }
      const alreadyInjected = payload.messages.some(
        (m) => typeof m.source === 'object' && m.source !== null && 'kind' in m.source && m.source.kind === 'memory-retrieval',
      )
      if (alreadyInjected) return next()

      const query = extractUserText(payload.messages)
      if (query.length < 8) return next()

      const result = await ctx.memory.retrieve(
        {
          query,
          topK: resolved.defaultTopK,
          minScore: resolved.autoRetrieveMinScore,
        },
        resolved.autoRetrieveBudgetTokens,
      )

      if (result.hits.length === 0) return next()

      const formatted = ctx.memory.formatHitsForContext(result.hits)
      const injectedMsg: UserMessage = {
        id: MessageId(`mem_${randomUUID()}`),
        role: 'user',
        content: [
          {
            type: 'text',
            text: `[ARCline Retrieved External Memory — ${result.hits.length} hit(s), ${result.totalTokensInjected} tokens]\n${formatted}`,
          },
        ],
        source: memoryRetrievalSource(query, result.hits.map((h) => h.chunkId)),
      }
      payload.messages.unshift(injectedMsg)
      return next()
    })
  }
}
