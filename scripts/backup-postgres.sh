#!/bin/bash
BACKUP_DIR="/backups/postgres"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
mkdir -p $BACKUP_DIR

docker compose -f /root/edilflow-creative/docker-compose.yml exec -T postgres \
  pg_dump -U edilflow edilflow > "$BACKUP_DIR/edilflow_$TIMESTAMP.sql"

find $BACKUP_DIR -name "*.sql" -mtime +7 -delete

echo "[$(date)] Backup completato: edilflow_$TIMESTAMP.sql"
