#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","videoId","clientId","actorId","uspId","impressions","clicks","ctr","spend","dateRange","createdAt" from "KPI") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy kpis(id,video_id,client_id,actor_id,usp_id,impressions,clicks,ctr,spend,date_range,created_at) from stdin with csv"
