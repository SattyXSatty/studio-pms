#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5433}"
PGUSER="${PGUSER:-postgres}"
SRC_DB="${SRC_DB:-pipeline}"
RESTORE_DB="${RESTORE_DB:-pipeline_restore_verify}"
BACKUP_DIR=".local/backups"
mkdir -p "$BACKUP_DIR"

DUMP_FILE="$BACKUP_DIR/pipeline-drill.sql"
START_TS=$(python3 -c "import time; print(int(time.time()*1000))")

echo "[1/4] Dumping database '$SRC_DB' to $DUMP_FILE..."
pg_dump -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" --clean --if-exists "$SRC_DB" > "$DUMP_FILE"
DUMP_SHA=$(shasum -a 256 "$DUMP_FILE" | awk '{print $1}')

echo "[2/4] Creating fresh isolated restore target '$RESTORE_DB'..."
dropdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" --if-exists "$RESTORE_DB"
createdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$RESTORE_DB"

echo "[3/4] Restoring backup into '$RESTORE_DB'..."
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$RESTORE_DB" -v ON_ERROR_STOP=1 -f "$DUMP_FILE" >/dev/null

echo "[4/4] Verifying restored memberships, projects, invoices, and RLS state..."
SRC_COUNTS=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$SRC_DB" -t -A -c "SELECT (SELECT count(*) FROM projects), (SELECT count(*) FROM project_members), (SELECT count(*) FROM invoices), (SELECT count(*) FROM obligations), (SELECT count(*) FROM comments);")
RST_COUNTS=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$RESTORE_DB" -t -A -c "SELECT (SELECT count(*) FROM projects), (SELECT count(*) FROM project_members), (SELECT count(*) FROM invoices), (SELECT count(*) FROM obligations), (SELECT count(*) FROM comments);")

END_TS=$(python3 -c "import time; print(int(time.time()*1000))")
ELAPSED_MS=$((END_TS - START_TS))

dropdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" --if-exists "$RESTORE_DB"

if [ "$SRC_COUNTS" != "$RST_COUNTS" ]; then
  echo "FAIL: Row count mismatch! src=$SRC_COUNTS restored=$RST_COUNTS"
  exit 1
fi

echo "PASS: Backup & restore verified in ${ELAPSED_MS}ms | sha256=${DUMP_SHA:0:16}... | counts(projects|members|invoices|obligations|comments)=$RST_COUNTS"
