-- shipsite_events: platform event record. Columns per the measurement kit:
-- id TEXT PRIMARY KEY ("evt_" + 16 lowercase hex for page events, "evs_" for
-- server-written payment events), name, path, props (JSON object), occurred_at
-- (Worker ISO time), sid (visit id the page sent, empty in aggregate mode).
-- Rebuilds the earlier autoincrement schema without losing stored rows.
ALTER TABLE shipsite_events RENAME TO shipsite_events_legacy;

CREATE TABLE shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT,
  props TEXT,
  occurred_at TEXT NOT NULL,
  sid TEXT
);

INSERT OR IGNORE INTO shipsite_events (id, name, path, props, occurred_at, sid)
SELECT 'evt_' || lower(hex(randomblob(8))),
       name,
       path,
       props,
       COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', created_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       NULL
FROM shipsite_events_legacy;

DROP TABLE shipsite_events_legacy;

CREATE INDEX IF NOT EXISTS idx_shipsite_events_occurred_at ON shipsite_events (occurred_at);
CREATE INDEX IF NOT EXISTS idx_shipsite_events_name ON shipsite_events (name, occurred_at);
