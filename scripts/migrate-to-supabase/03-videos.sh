#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","name","description","spokenCopy","hook","body","cta","fingerprint","duration","storageUrl","seasonality","status","analysisData","metaFbVideoId","audioFingerprint","audioFingerprintTail","faceSignature","faceSignatures","faceCount","createdAt","updatedAt" from "Video") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy videos(id,name,description,spoken_copy,hook,body,cta,fingerprint,duration,storage_url,seasonality,status,analysis_data,meta_fb_video_id,audio_fingerprint,audio_fingerprint_tail,face_signature,face_signatures,face_count,created_at,updated_at) from stdin with csv"
