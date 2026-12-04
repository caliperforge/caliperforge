CREATE TABLE health_readings (
  at      TEXT NOT NULL,
  reading TEXT NOT NULL CHECK (length(reading) > 0),
  cause   TEXT,
  value   REAL NOT NULL CHECK (value >= 0),
  detail  TEXT
);

CREATE INDEX health_readings_reading_at ON health_readings (reading, at);
