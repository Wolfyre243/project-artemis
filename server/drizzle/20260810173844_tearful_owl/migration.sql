CREATE TYPE "discovery_source" AS ENUM('finnhub', 'twelvedata', 'fmp', 'alpaca', 'news');--> statement-breakpoint
CREATE TYPE "recommendation_kind" AS ENUM('news_mention', 'mover', 'most_active', 'sector_screen');--> statement-breakpoint
CREATE TYPE "ticker_ingest_tier" AS ENUM('stream', 'poll', 'dormant');--> statement-breakpoint
ALTER TYPE "rule_type" ADD VALUE 'relative_volume' BEFORE 'rsi';--> statement-breakpoint
CREATE TABLE "sector" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" varchar(64) NOT NULL UNIQUE,
	"name" varchar(100) NOT NULL,
	"candidate_quota" integer DEFAULT 12 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sector_snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"sector_id" uuid NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"median_abs_percent_change" double precision,
	"average_percent_change" double precision,
	"median_relative_volume" double precision,
	"sample_size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recommendation" ADD COLUMN "kind" "recommendation_kind" DEFAULT 'news_mention'::"recommendation_kind" NOT NULL;--> statement-breakpoint
ALTER TABLE "recommendation" ADD COLUMN "relative_volume" double precision;--> statement-breakpoint
ALTER TABLE "recommendation" ADD COLUMN "sector_relative_score" real;--> statement-breakpoint
ALTER TABLE "recommendation" ADD COLUMN "avg_volume" bigint;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "ingest_tier" "ticker_ingest_tier" DEFAULT 'poll'::"ticker_ingest_tier" NOT NULL;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "sector_id" uuid;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "industry" varchar(255);--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "sector_relative_score" real;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "discovery_source" "discovery_source";--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "discovered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "last_price_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "market_cap" bigint;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "avg_volume" bigint;--> statement-breakpoint
ALTER TABLE "recommendation" ALTER COLUMN "mention_count" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "recommendation" ALTER COLUMN "window_minutes" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "sector_snapshot_sector_captured_at_idx" ON "sector_snapshot" ("sector_id","captured_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "sector_snapshot" ADD CONSTRAINT "sector_snapshot_sector_id_sector_id_fkey" FOREIGN KEY ("sector_id") REFERENCES "sector"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ticker" ADD CONSTRAINT "ticker_sector_id_sector_id_fkey" FOREIGN KEY ("sector_id") REFERENCES "sector"("id") ON DELETE SET NULL ON UPDATE CASCADE;