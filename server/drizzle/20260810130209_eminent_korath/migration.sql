CREATE TYPE "bar_interval" AS ENUM('1m', '5m', '1d');--> statement-breakpoint
CREATE TYPE "buy_rating" AS ENUM('strong_sell', 'sell', 'hold', 'buy', 'strong_buy');--> statement-breakpoint
CREATE TYPE "recommendation_status" AS ENUM('pending', 'promoted', 'rejected');--> statement-breakpoint
CREATE TYPE "signal_direction" AS ENUM('bullish', 'bearish', 'neutral');--> statement-breakpoint
CREATE TYPE "signal_source_path" AS ENUM('price', 'news');--> statement-breakpoint
CREATE TYPE "ticker_origin" AS ENUM('watchlist', 'discovered');--> statement-breakpoint
CREATE TABLE "bar" (
	"symbol" varchar(10),
	"interval" "bar_interval",
	"open_time" timestamp with time zone,
	"open" double precision NOT NULL,
	"high" double precision NOT NULL,
	"low" double precision NOT NULL,
	"close" double precision NOT NULL,
	"volume" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bar_pkey" PRIMARY KEY("symbol","interval","open_time")
);
--> statement-breakpoint
CREATE TABLE "recommendation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"symbol" varchar(10) NOT NULL,
	"mention_count" integer NOT NULL,
	"window_minutes" integer NOT NULL,
	"matched_keywords" jsonb NOT NULL,
	"percent_change" double precision,
	"status" "recommendation_status" DEFAULT 'pending'::"recommendation_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"symbol" varchar(10) NOT NULL,
	"rule_id" uuid NOT NULL,
	"triggered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"direction" "signal_direction" NOT NULL,
	"source_path" "signal_source_path" NOT NULL,
	"metrics" jsonb NOT NULL,
	"dedup_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "news" ADD COLUMN "external_id" varchar(255) NOT NULL;--> statement-breakpoint
ALTER TABLE "news" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "source" ADD COLUMN "slug" varchar(100) NOT NULL;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "name" varchar(255);--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "exchange" varchar(50);--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "origin" "ticker_origin" DEFAULT 'watchlist'::"ticker_origin" NOT NULL;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "score" real;--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "buy_rating" "buy_rating";--> statement-breakpoint
ALTER TABLE "ticker" ADD COLUMN "last_evaluated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "news" ADD CONSTRAINT "news_external_id_key" UNIQUE("external_id");--> statement-breakpoint
ALTER TABLE "source" ADD CONSTRAINT "source_slug_key" UNIQUE("slug");--> statement-breakpoint
CREATE INDEX "recommendation_symbol_created_at_idx" ON "recommendation" ("symbol","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "signal_symbol_triggered_at_idx" ON "signal" ("symbol","triggered_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "signal_rule_triggered_at_idx" ON "signal" ("rule_id","triggered_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "bar" ADD CONSTRAINT "bar_symbol_ticker_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "ticker"("symbol") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "recommendation" ADD CONSTRAINT "recommendation_symbol_ticker_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "ticker"("symbol") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "signal" ADD CONSTRAINT "signal_symbol_ticker_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "ticker"("symbol") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "signal" ADD CONSTRAINT "signal_rule_id_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;