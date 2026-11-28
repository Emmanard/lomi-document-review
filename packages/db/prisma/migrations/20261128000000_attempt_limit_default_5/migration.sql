-- Five attempts by default (the brief sets no retry count; see README).
ALTER TABLE "extraction_runs" ALTER COLUMN "attempt_limit" SET DEFAULT 5;
