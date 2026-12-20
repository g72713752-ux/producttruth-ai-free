import { Memory, type MemoryConfig } from 'mem0ai/oss';
import type { Mem0RuntimeConfig } from './mem0.config.js';
import type { RawMem0Client, RawMem0SearchItem } from './mem0.types.js';

export const SCRAPING_CUSTOM_INSTRUCTIONS = [
  'Extract concise, reusable marketplace scraping knowledge (selectors, DOM structure, failure causes, recovery strategies, pagination rules).',
  'NEVER store personal user information, emails, passwords, cookies, tokens, or unrelated conversational text.',
  'Preserve exact CSS selector tokens and error classifications verbatim.',
].join(' ');

interface InMemoryDocEntry {
  vector: number[];
  id: string;
  metadata: Record<string, unknown>;
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Pure TypeScript LangChain-compatible vector store for non-production local/CI runs
 * where native better-sqlite3 bindings are intentionally skipped or Supabase is unconfigured.
 */
function createPureJsLangchainVectorStore(dimension: number) {
  const docs = new Map<string, InMemoryDocEntry>();
  return {
    embedding: { embeddingDimension: dimension },
    embeddings: { embeddingDimension: dimension },
    async addVectors(
      vectors: number[][],
      documents: Array<{ metadata?: Record<string, unknown> }>,
      options?: { ids?: string[] },
    ) {
      for (let i = 0; i < vectors.length; i++) {
        const meta = { ...(documents[i]?.metadata ?? {}) };
        const id = options?.ids?.[i] ?? String(meta._mem0_id ?? `doc-${docs.size + 1}`);
        meta._mem0_id = id;
        docs.set(id, { vector: vectors[i] ?? [], id, metadata: meta });
      }
    },
    async similaritySearchVectorWithScore(query: number[], k: number) {
      const scored = Array.from(docs.values()).map((entry) => ({
        doc: { pageContent: '', metadata: entry.metadata },
        score: cosineSimilarity(query, entry.vector),
      }));
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, k).map((item) => [item.doc, item.score]);
    },
    async delete(params: { filter?: { _mem0_id?: string }; ids?: string[] }) {
      const id = params?.filter?._mem0_id;
      if (id) docs.delete(id);
      for (const delId of params?.ids ?? []) docs.delete(delId);
    },
  };
}

export class OfficialMem0SdkClient implements RawMem0Client {
  private readonly memory: Memory;
  private readonly localVectorStore?: ReturnType<typeof createPureJsLangchainVectorStore>;

  constructor(
    private readonly runtime: Mem0RuntimeConfig,
    customMemoryConfig?: Partial<MemoryConfig>,
  ) {
    // Prevent mem0ai OSS client from sending outbound anonymous telemetry pings
    if (!process.env.MEM0_TELEMETRY) {
      process.env.MEM0_TELEMETRY = 'false';
    }
    if (runtime.vectorStore !== 'supabase') {
      this.localVectorStore = createPureJsLangchainVectorStore(runtime.embeddingDims);
    }
    const llmConfig =
      runtime.llmProvider === 'gemini'
        ? {
            provider: 'gemini',
            config: {
              apiKey: runtime.llmApiKey,
              model: runtime.llmModel,
            },
          }
        : {
            provider: 'openai',
            config: {
              apiKey: runtime.llmApiKey,
              baseURL: runtime.llmBaseUrl,
              model: runtime.llmModel,
              timeout: runtime.writeTimeoutMs,
            },
          };

    const embedderConfig =
      runtime.embedderProvider === 'openai'
        ? {
            provider: 'openai',
            config: {
              apiKey: runtime.embedderApiKey,
              model: runtime.embedderModel,
              ...(runtime.embedderBaseUrl ? { baseURL: runtime.embedderBaseUrl } : {}),
              embeddingDims: runtime.embeddingDims,
            },
          }
        : runtime.embedderProvider === 'gemini'
          ? {
              provider: 'gemini',
              config: {
                apiKey: runtime.embedderApiKey,
                model: runtime.embedderModel,
                embeddingDims: runtime.embeddingDims,
              },
            }
          : {
              provider: 'fastembed',
              config: {
                model: runtime.embedderModel,
                embeddingDims: runtime.embeddingDims,
              },
            };

    const vectorStoreConfig =
      runtime.vectorStore === 'supabase'
        ? {
            provider: 'supabase',
            config: {
              supabaseUrl: runtime.supabaseUrl,
              supabaseKey: runtime.supabaseKey,
              tableName: runtime.collectionName,
              dimension: runtime.embeddingDims,
            },
          }
        : {
            provider: 'langchain',
            config: {
              client:
                this.localVectorStore ?? createPureJsLangchainVectorStore(runtime.embeddingDims),
              dimension: runtime.embeddingDims,
            },
          };

    const historyConfig: Partial<MemoryConfig> =
      runtime.historyStore === 'supabase' && runtime.supabaseUrl && runtime.supabaseKey
        ? {
            historyStore: {
              provider: 'supabase',
              config: {
                supabaseUrl: runtime.supabaseUrl,
                supabaseKey: runtime.supabaseKey,
                tableName: 'mem0_memory_history',
              },
            },
          }
        : runtime.historyStore === 'none'
          ? { disableHistory: true }
          : {
              historyStore: {
                provider: 'memory',
                config: {},
              },
            };

    this.memory = new Memory({
      version: 'v1.1',
      customInstructions: SCRAPING_CUSTOM_INSTRUCTIONS,
      llm: llmConfig,
      embedder: embedderConfig,
      vectorStore: vectorStoreConfig,
      ...historyConfig,
      ...customMemoryConfig,
    });
  }

  async add(
    messages: string | Array<{ role: string; content: string }>,
    options: {
      agentId: string;
      metadata?: Record<string, unknown>;
      infer?: boolean;
    },
  ): Promise<{ results: RawMem0SearchItem[] }> {
    const res = await this.memory.add(messages, {
      agentId: options.agentId,
      metadata: options.metadata,
      infer: options.infer ?? false,
    });
    return {
      results: (res.results ?? []).map((r) => ({
        id: r.id,
        memory: r.memory,
        score: r.score,
        metadata: r.metadata,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
    };
  }

  async search(
    query: string,
    options: {
      agentId?: string;
      topK?: number;
      filters?: Record<string, unknown>;
    },
  ): Promise<{ results: RawMem0SearchItem[] }> {
    const combinedFilters: Record<string, unknown> = {
      ...(options.filters ?? {}),
      ...(options.agentId ? { agent_id: options.agentId } : {}),
    };
    const res = await this.memory.search(query, {
      topK: options.topK ?? this.runtime.searchLimit,
      threshold: 0.05,
      filters: combinedFilters,
    });
    return {
      results: (res.results ?? []).map((r) => ({
        id: r.id,
        memory: r.memory,
        score: r.score,
        metadata: r.metadata,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
    };
  }

  async getAll(options: {
    agentId?: string;
    topK?: number;
    filters?: Record<string, unknown>;
  }): Promise<{ results: RawMem0SearchItem[] }> {
    const combinedFilters: Record<string, unknown> = {
      ...(options.filters ?? {}),
      ...(options.agentId ? { agent_id: options.agentId } : {}),
    };
    const res = await this.memory.getAll({
      topK: options.topK ?? 50,
      filters: combinedFilters,
    });
    return {
      results: (res.results ?? []).map((r) => ({
        id: r.id,
        memory: r.memory,
        score: r.score,
        metadata: r.metadata,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
    };
  }

  async update(
    memoryId: string,
    options: { text?: string; metadata?: Record<string, unknown> },
  ): Promise<{ message: string }> {
    try {
      return await this.memory.update(memoryId, options);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        this.runtime.vectorStore === 'memory' &&
        /not reliably supported|not supported/i.test(msg)
      ) {
        return { message: 'memory vector store metadata update skipped cleanly' };
      }
      throw err;
    }
  }

  async delete(memoryId: string): Promise<{ message: string }> {
    try {
      return await this.memory.delete(memoryId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.localVectorStore && /not reliably supported|not supported/i.test(msg)) {
        await this.localVectorStore.delete({ ids: [memoryId] });
        return { message: 'deleted from pure-JS vector store' };
      }
      throw err;
    }
  }

  async healthCheck(): Promise<{ healthy: boolean; message: string }> {
    if (!this.runtime.enabled) {
      return { healthy: false, message: 'Mem0 integration is disabled.' };
    }
    return {
      healthy: true,
      message: `Mem0 OSS initialized (${this.runtime.vectorStore}/${this.runtime.embedderProvider}/${this.runtime.llmProvider})`,
    };
  }
}
