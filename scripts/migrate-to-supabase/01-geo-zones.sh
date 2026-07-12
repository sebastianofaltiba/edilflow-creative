#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","label","latitude","longitude","radiusKm" from "GeoZone") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy geo_zones(id,label,latitude,longitude,radius_km) from stdin with csv"
