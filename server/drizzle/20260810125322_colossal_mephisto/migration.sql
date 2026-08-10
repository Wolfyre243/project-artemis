CREATE TYPE "rule_tier" AS ENUM('template', 'ai');--> statement-breakpoint
CREATE TYPE "rule_type" AS ENUM('pct_move', 'volume_ratio', 'rsi', 'sma_cross', 'headline_spike', 'news_sentiment', 'mention_spike');--> statement-breakpoint
CREATE TABLE "news" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"headline" text NOT NULL,
	"url" text,
	"source_id" uuid,
	"published_at" timestamp with time zone NOT NULL,
	"sentiment_score" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(255) NOT NULL UNIQUE,
	"type" "rule_type" NOT NULL,
	"params" jsonb NOT NULL,
	"tier" "rule_tier" DEFAULT 'template'::"rule_tier" NOT NULL,
	"cooldown_seconds" integer DEFAULT 300 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(100) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticker" (
	"symbol" varchar(10) PRIMARY KEY,
	"is_active" boolean DEFAULT true NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticker_news" (
	"symbol" varchar(10),
	"news_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticker_news_pkey" PRIMARY KEY("symbol","news_id")
);
--> statement-breakpoint
ALTER TABLE "news" ADD CONSTRAINT "news_source_id_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "source"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ticker_news" ADD CONSTRAINT "ticker_news_symbol_ticker_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "ticker"("symbol") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ticker_news" ADD CONSTRAINT "ticker_news_news_id_news_id_fkey" FOREIGN KEY ("news_id") REFERENCES "news"("id") ON DELETE CASCADE ON UPDATE CASCADE;