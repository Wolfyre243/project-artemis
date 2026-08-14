import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, cosineDistance, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import { event as eventTable } from '@/db/schema';
import { EMBEDDINGS_TOKEN, type Embeddings } from './llm.provider';

/** An AI output on its way into long-term memory. */
export interface RecordableEvent {
  kind:
    | 'signal_digest'
    | 'article_intel'
    | 'theme_scan'
    | 'rerate'
    | 'window_digest';
  summary: string;
  model: string;
  symbol?: string | null;
  signalId?: string | null;
  occurredAt?: Date;
  promptTokens?: number | null;
  completionTokens?: number | null;
}

/** A past event retrieved as context, with how close it was. */
export interface SimilarEvent {
  summary: string;
  kind: string;
  occurredAt: Date;
  /** Cosine similarity in 0-1; 1 is identical. */
  similarity: number;
}

/**
 * Ignore matches below this. A nearest neighbour is always *a* neighbour, and
 * padding a prompt with the least-unrelated event in the table is worse than
 * sending no context: the model treats whatever it is given as relevant.
 */
const MIN_SIMILARITY = 0.6;

/**
 * Long-term memory for the AI layer — the write and read halves of the RAG loop
 * described in `docs/PLAN.md` §3.
 *
 * Embeddings are computed for `event` rows only, never per ingested article.
 * Retrieval only pays where there is something worth retrieving, and embedding
 * every headline in the feed would be the largest recurring cost in the system
 * for no query anyone makes.
 */
@Injectable()
export class EventService {
  private readonly logger = new Logger(EventService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    @Inject(EMBEDDINGS_TOKEN) private readonly embeddings: Embeddings,
    private readonly config: AiConfigProvider,
  ) {}

  async embed(text: string): Promise<number[]> {
    return this.embeddings.embedQuery(text);
  }

  /**
   * Persists an event, embedding it first.
   *
   * @param embedding a vector already computed for this text, to avoid paying
   * for the same embedding twice when the caller needed it for retrieval.
   * @returns the row id, or null when the write failed. Never throws: losing a
   * memory entry must not lose the message that was already sent.
   */
  async record(
    input: RecordableEvent,
    embedding?: number[],
  ): Promise<string | null> {
    try {
      const vector = embedding ?? (await this.embed(input.summary));

      const [row] = await this.db
        .insert(eventTable)
        .values({
          symbol: input.symbol ?? null,
          kind: input.kind,
          summary: input.summary,
          embedding: vector,
          model: input.model,
          signalId: input.signalId ?? null,
          occurredAt: input.occurredAt ?? new Date(),
          promptTokens: input.promptTokens ?? null,
          completionTokens: input.completionTokens ?? null,
        })
        .returning({ id: eventTable.id });

      return row?.id ?? null;
    } catch (error) {
      this.logger.warn(
        `Could not record ${input.kind} event: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * The most similar past events for a symbol.
   *
   * Scoped to the symbol on purpose: "the last time this happened to *this*
   * company" is the question the digest is asking, and a market-wide nearest
   * neighbour would answer a different one. Returns an empty array rather than
   * throwing, so a retrieval failure degrades the digest instead of losing it.
   */
  async similar(symbol: string, embedding: number[]): Promise<SimilarEvent[]> {
    const similarity = sql<number>`1 - (${cosineDistance(eventTable.embedding, embedding)})`;

    try {
      return await this.db
        .select({
          summary: eventTable.summary,
          kind: eventTable.kind,
          occurredAt: eventTable.occurredAt,
          similarity,
        })
        .from(eventTable)
        .where(
          and(
            eq(eventTable.symbol, symbol),
            isNotNull(eventTable.embedding),
            gt(similarity, MIN_SIMILARITY),
          ),
        )
        .orderBy(cosineDistance(eventTable.embedding, embedding))
        .limit(this.config.ragTopK);
    } catch (error) {
      this.logger.warn(
        `Similar-event lookup failed for ${symbol}: ${(error as Error).message}`,
      );
      return [];
    }
  }
}
