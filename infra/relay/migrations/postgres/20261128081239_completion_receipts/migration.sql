CREATE TABLE "relay_completion_receipts" (
	"environment_id" varchar(191),
	"environment_public_key" text,
	"thread_id" varchar(512),
	"user_id" varchar(191),
	"completed_at" varchar(64),
	"received_at" varchar(64) NOT NULL,
	CONSTRAINT "relay_completion_receipts_pkey" PRIMARY KEY("environment_id","environment_public_key","thread_id","user_id","completed_at")
);
--> statement-breakpoint
CREATE INDEX "idx_relay_completion_receipts_received" ON "relay_completion_receipts" ("received_at");--> statement-breakpoint
ALTER TABLE "relay_completion_receipts" ADD CONSTRAINT "relay_completion_receipts_48cXgtkAHR1M_fkey" FOREIGN KEY ("user_id","environment_id") REFERENCES "relay_environment_links"("user_id","environment_id") ON DELETE CASCADE;