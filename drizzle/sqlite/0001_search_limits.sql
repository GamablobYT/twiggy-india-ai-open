ALTER TABLE `carts` ADD `search_avoid` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `carts` ADD `search_max_price` integer;