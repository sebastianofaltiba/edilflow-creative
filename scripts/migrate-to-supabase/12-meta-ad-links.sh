#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","fbAdId","fbAdName","fbAdsetId","fbCampaignId","clientId","firstSeenAt" from "MetaAdLink") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy meta_ad_links(id,fb_ad_id,fb_ad_name,fb_adset_id,fb_campaign_id,client_id,first_seen_at) from stdin with csv"
