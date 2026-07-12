#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "key","value","updatedAt" from "AppSetting") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy app_settings(key,value,updated_at) from stdin with csv"
