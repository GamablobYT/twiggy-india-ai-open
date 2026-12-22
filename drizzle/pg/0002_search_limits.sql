ALTER TABLE "carts" ADD COLUMN "search_avoid" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "search_max_price" integer;