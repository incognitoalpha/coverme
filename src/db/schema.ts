export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  opted_in INTEGER NOT NULL DEFAULT 1 CHECK (opted_in IN (0, 1))
);

CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  assigned_to TEXT REFERENCES workers(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN (
    'ASSIGNED', 'OPEN', 'FILLING', 'FILLED',
    'PENDING_APPROVAL', 'UNFILLED', 'CANCELLED'
  )),
  CHECK (start < end),
  CHECK (status != 'ASSIGNED' OR assigned_to IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN (
    'PENDING', 'CALLING', 'ACCEPTED', 'DECLINED', 'CONDITIONAL',
    'BUSY', 'NO_ANSWER', 'FAILED', 'VOICEMAIL', 'OPTED_OUT', 'CANCELLED'
  )),
  condition TEXT,
  call_sid TEXT UNIQUE,
  UNIQUE (shift_id, worker_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS offers_one_accepted_per_shift
  ON offers (shift_id)
  WHERE status = 'ACCEPTED';

CREATE INDEX IF NOT EXISTS offers_shift_id_idx ON offers (shift_id);
CREATE INDEX IF NOT EXISTS offers_worker_id_idx ON offers (worker_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id TEXT REFERENCES shifts(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS events_shift_id_at_idx ON events (shift_id, at);
`;
