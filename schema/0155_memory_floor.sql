CREATE TABLE memory_spells (started TEXT PRIMARY KEY, ended TEXT, lowest INTEGER NOT NULL CHECK (lowest >= 0));

INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at) VALUES ('host.min_free_mb', '4096', 'ceo', 'ruling', 'issue-2388', '2026-12-07');
