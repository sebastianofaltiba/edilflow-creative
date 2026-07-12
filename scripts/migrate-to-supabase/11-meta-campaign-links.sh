#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","fbCampaignId","fbCampaignName","clientId","videoId","principalFbAdId","status","fbActive","firstSeenAt","decidedAt" from "MetaCampaignLink") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy meta_campaign_links(id,fb_campaign_id,fb_campaign_name,client_id,video_id,principal_fb_ad_id,status,fb_active,first_seen_at,decided_at) from stdin with csv"
