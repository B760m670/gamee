CREATE TABLE online (
  peer TEXT PRIMARY KEY,
  session TEXT NOT NULL,
  tag TEXT NOT NULL,
  bucket TEXT NOT NULL,
  seen INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX online_tag ON online(tag,seen);
--> statement-breakpoint
CREATE INDEX online_expiry ON online(seen);
--> statement-breakpoint
CREATE TABLE pipes (
  id TEXT PRIMARY KEY,
  a TEXT NOT NULL, b TEXT NOT NULL,
  sa TEXT NOT NULL, sb TEXT NOT NULL,
  live_a INTEGER NOT NULL, live_b INTEGER NOT NULL,
  seq_a INTEGER NOT NULL DEFAULT 0, seq_b INTEGER NOT NULL DEFAULT 0,
  ack_a INTEGER NOT NULL DEFAULT 0, ack_b INTEGER NOT NULL DEFAULT 0,
  data_a TEXT NOT NULL DEFAULT '', data_b TEXT NOT NULL DEFAULT '',
  traffic INTEGER NOT NULL DEFAULT 0,
  UNIQUE(a,b), CHECK(a < b)
);
--> statement-breakpoint
CREATE INDEX pipes_b ON pipes(b);
