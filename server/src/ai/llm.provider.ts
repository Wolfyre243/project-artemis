import type { Provider } from '@nestjs/common';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { AiConfigProvider } from '@/config/ai.config';

/**
 * The three model clients, provided under string tokens rather than through
 * wrapper service classes — the same shape `DATABASE_CLIENT_TOKEN` and
 * `REDIS_CLIENT_TOKEN` use for their infrastructure clients.
 *
 * Two chat models rather than one: extraction wants determinism and the lowest
 * price per call, while the digest is prose a human reads. Keeping them separate
 * providers means buying quality for the prose is an env-var change.
 */
export const CHAT_MODEL_TOKEN = 'AI_CHAT_MODEL';
export const DIGEST_MODEL_TOKEN = 'AI_DIGEST_MODEL';
export const EMBEDDINGS_TOKEN = 'AI_EMBEDDINGS';

export type ChatModel = ChatOpenAI;
export type Embeddings = OpenAIEmbeddings;

/**
 * `maxRetries: 0` is deliberate. BullMQ already owns the retry policy for every
 * job, and the digest worker falls back to the templated alert on failure —
 * a retry layer inside the client would multiply cost to reach the same
 * fallback, only slower.
 */
const shared = (config: AiConfigProvider) => ({
  apiKey: config.apiKey ?? 'ai-disabled',
  timeout: config.timeoutMs,
  maxRetries: 0,
});

export const llmProviders: Provider[] = [
  {
    provide: CHAT_MODEL_TOKEN,
    inject: [AiConfigProvider],
    useFactory: (config: AiConfigProvider): ChatModel =>
      new ChatOpenAI({
        ...shared(config),
        model: config.chatModel,
        // Extraction must be reproducible: the same article read twice should
        // not admit a ticker once and ignore it the next time.
        temperature: 0,
      }),
  },
  {
    provide: DIGEST_MODEL_TOKEN,
    inject: [AiConfigProvider],
    useFactory: (config: AiConfigProvider): ChatModel =>
      new ChatOpenAI({
        ...shared(config),
        model: config.digestModel,
        temperature: 0.2,
      }),
  },
  {
    provide: EMBEDDINGS_TOKEN,
    inject: [AiConfigProvider],
    useFactory: (config: AiConfigProvider): Embeddings =>
      new OpenAIEmbeddings({
        ...shared(config),
        model: config.embeddingModel,
        // Must match the `event.embedding` column width, which is fixed by a
        // migration and cannot be changed from configuration.
        dimensions: EMBEDDING_DIMENSIONS,
      }),
  },
];

/** The width of `event.embedding`. See the column's doc comment in `schema.ts`. */
export const EMBEDDING_DIMENSIONS = 1536;
