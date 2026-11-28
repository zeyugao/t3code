CREATE TABLE "relay_completion_queue_starts" (
	"environment_id" varchar(191),
	"environment_public_key" text,
	"thread_id" varchar(512),
	"user_id" varchar(191),
	"completed_at" varchar(64),
	"queued_at" varchar(64) NOT NULL,
	CONSTRAINT "relay_completion_queue_starts_pkey" PRIMARY KEY("environment_id","environment_public_key","thread_id","user_id","completed_at")
);
--> statement-breakpoint
CREATE INDEX "idx_relay_completion_queue_starts_queued" ON "relay_completion_queue_starts" ("queued_at");--> statement-breakpoint
ALTER TABLE "relay_completion_queue_starts" ADD CONSTRAINT "relay_completion_queue_starts_apUCn9NVlUGM_fkey" FOREIGN KEY ("user_id","environment_id") REFERENCES "relay_environment_links"("user_id","environment_id") ON DELETE CASCADE;