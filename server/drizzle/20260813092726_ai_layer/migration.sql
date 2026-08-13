CREATE TYPE "ai_event_kind" AS ENUM('signal_digest', 'article_intel', 'theme_scan', 'rerate');--> statement-breakpoint
CREATE TYPE "catalyst_kind" AS ENUM('earnings', 'guidance', 'mna', 'regulatory', 'product', 'contract', 'analyst', 'macro', 'legal', 'other');--> statement-breakpoint
CREATE TYPE "intel_symbol_role" AS ENUM('primary', 'peer');--> statement-breakpoint
ALTER TYPE "discovery_source" ADD VALUE 'ai';--> statement-breakpoint
ALTER TYPE "recommendation_kind" ADD VALUE 'ai_news';--> statement-breakpoint
CREATE TABLE "article_intel" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"news_id" uuid NOT NULL UNIQUE,
	"catalyst" "catalyst_kind" NOT NULL,
	"sentiment" real NOT NULL,
	"forward_looking" boolean NOT NULL,
	"horizon_days" integer,
	"novelty" real NOT NULL,
	"confidence" real NOT NULL,
	"rationale" text NOT NULL,
	"model" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "article_intel_symbol" (
	"intel_id" uuid,
	"symbol" varchar(10),
	"role" "intel_symbol_role" NOT NULL,
	"direction" "signal_direction" NOT NULL,
	"confidence" real NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_intel_symbol_pkey" PRIMARY KEY("intel_id","symbol")
);
--> statement-breakpoint
CREATE TABLE "article_intel_theme" (
	"intel_id" uuid,
	"theme_id" uuid,
	"strength" real NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_intel_theme_pkey" PRIMARY KEY("intel_id","theme_id")
);
--> statement-breakpoint
CREATE TABLE "event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"symbol" varchar(10),
	"kind" "ai_event_kind" NOT NULL,
	"summary" text NOT NULL,
	"embedding" vector(1536),
	"model" varchar(64) NOT NULL,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"signal_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "theme" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" varchar(64) NOT NULL UNIQUE,
	"label" varchar(120) NOT NULL,
	"sector_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "theme_snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"theme_id" uuid NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"article_count" integer NOT NULL,
	"distinct_symbols" integer NOT NULL,
	"mean_sentiment" double precision,
	"momentum_z_score" double precision,
	"sample_size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "ai_score" real;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "ai_rating" "buy_rating";--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "ai_confidence" real;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "ai_rated_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "article_intel_created_at_idx" ON "article_intel" ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "article_intel_symbol_symbol_idx" ON "article_intel_symbol" ("symbol");--> statement-breakpoint
CREATE INDEX "event_symbol_occurred_at_idx" ON "event" ("symbol","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "event_embedding_idx" ON "event" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "theme_snapshot_theme_captured_at_idx" ON "theme_snapshot" ("theme_id","captured_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "article_intel" ADD CONSTRAINT "article_intel_news_id_news_id_fkey" FOREIGN KEY ("news_id") REFERENCES "news"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "article_intel_symbol" ADD CONSTRAINT "article_intel_symbol_intel_id_article_intel_id_fkey" FOREIGN KEY ("intel_id") REFERENCES "article_intel"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "article_intel_theme" ADD CONSTRAINT "article_intel_theme_intel_id_article_intel_id_fkey" FOREIGN KEY ("intel_id") REFERENCES "article_intel"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "article_intel_theme" ADD CONSTRAINT "article_intel_theme_theme_id_theme_id_fkey" FOREIGN KEY ("theme_id") REFERENCES "theme"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_symbol_ticker_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "ticker"("symbol") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_signal_id_signal_id_fkey" FOREIGN KEY ("signal_id") REFERENCES "signal"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "theme" ADD CONSTRAINT "theme_sector_id_sector_id_fkey" FOREIGN KEY ("sector_id") REFERENCES "sector"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "theme_snapshot" ADD CONSTRAINT "theme_snapshot_theme_id_theme_id_fkey" FOREIGN KEY ("theme_id") REFERENCES "theme"("id") ON DELETE CASCADE ON UPDATE CASCADE;