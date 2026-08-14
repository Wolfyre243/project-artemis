CREATE TYPE "forecast_source" AS ENUM('admission', 'rerate', 'digest');--> statement-breakpoint
ALTER TYPE "ai_event_kind" ADD VALUE 'window_digest';--> statement-breakpoint
CREATE TABLE "forecast" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"symbol" varchar(10) NOT NULL,
	"source" "forecast_source" NOT NULL,
	"event_id" uuid,
	"stance" "signal_direction" NOT NULL,
	"ai_score" real NOT NULL,
	"conviction" real NOT NULL,
	"factors" jsonb NOT NULL,
	"expected_move_percent" real,
	"horizon_days" integer NOT NULL,
	"base_price" real NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"realized_percent" real,
	"directional_hit" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_citation" (
	"forecast_id" uuid,
	"news_id" uuid,
	"stance" "signal_direction" NOT NULL,
	"claim" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forecast_citation_pkey" PRIMARY KEY("forecast_id","news_id")
);
--> statement-breakpoint
ALTER TABLE "news" ADD COLUMN "headline_fingerprint" varchar(40);--> statement-breakpoint
CREATE INDEX "forecast_symbol_made_at_idx" ON "forecast" ("symbol","made_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "forecast_resolved_at_idx" ON "forecast" ("resolved_at","made_at");--> statement-breakpoint
CREATE INDEX "news_published_at_idx" ON "news" ("published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "news_headline_fingerprint_idx" ON "news" ("headline_fingerprint");--> statement-breakpoint
ALTER TABLE "forecast" ADD CONSTRAINT "forecast_symbol_ticker_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "ticker"("symbol") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "forecast" ADD CONSTRAINT "forecast_event_id_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "event"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "forecast_citation" ADD CONSTRAINT "forecast_citation_forecast_id_forecast_id_fkey" FOREIGN KEY ("forecast_id") REFERENCES "forecast"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "forecast_citation" ADD CONSTRAINT "forecast_citation_news_id_news_id_fkey" FOREIGN KEY ("news_id") REFERENCES "news"("id") ON DELETE CASCADE ON UPDATE CASCADE;