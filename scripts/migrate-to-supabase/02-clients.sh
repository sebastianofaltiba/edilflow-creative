#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","name","referente","projectManager","indirizzo","raggioKm","budgetGiornaliero","setter","obiettivoAppuntamenti","orariAppuntamenti","durataAppuntamenti","distanzaAppuntamenti","zoneOperative","latitude","longitude","metaAdAccountId","metaAdAccountName","metaCampaignPrefix","attivo","geoZoneId","createdAt" from "Client") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy clients(id,name,referente,project_manager,indirizzo,raggio_km,budget_giornaliero,setter,obiettivo_appuntamenti,orari_appuntamenti,durata_appuntamenti,distanza_appuntamenti,zone_operative,latitude,longitude,meta_ad_account_id,meta_ad_account_name,meta_campaign_prefix,attivo,geo_zone_id,created_at) from stdin with csv"
