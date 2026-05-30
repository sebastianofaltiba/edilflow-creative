# VPS Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy EdilFlow Creative (frontend + backend + DB + storage) su VPS Hostinger, accessibile via `http://69.62.116.31`

**Architecture:** Docker Compose con 5 container (Nginx, Backend, PostgreSQL, MinIO, Dozzle) su un singolo VPS Ubuntu 24.04. Nginx fa da reverse proxy e serve il frontend statico. Tutti i servizi interni non sono esposti al pubblico.

**Tech Stack:** Docker, Docker Compose, Nginx, Node.js 20, PostgreSQL 15, MinIO, Dozzle

---

## File da creare

| File | Responsabilità |
|------|---------------|
| `docker-compose.yml` | Orchestrazione di tutti i container |
| `backend/Dockerfile` | Build del container backend Node.js |
| `nginx/nginx.conf` | Configurazione reverse proxy + frontend statico |
| `nginx/Dockerfile` | Container Nginx con frontend incluso |
| `scripts/backup-postgres.sh` | Script backup giornaliero DB |

---

### Task 1: Connessione al server e setup base

**Obiettivo:** Installare Docker e Docker Compose sul VPS.

- [ ] **Step 1: Connetti al server via SSH**

```bash
ssh root@69.62.116.31
```

Password: fornita dall'utente.

- [ ] **Step 2: Aggiorna il sistema**

```bash
apt update && apt upgrade -y
```

- [ ] **Step 3: Installa Docker**

```bash
curl -fsSL https://get.docker.com | sh
```

- [ ] **Step 4: Verifica Docker funziona**

```bash
docker --version
docker compose version
```

Expected: versioni Docker e Docker Compose stampate senza errori.

- [ ] **Step 5: Installa ffmpeg (serve per face recognition)**

```bash
apt install -y ffmpeg
```

- [ ] **Step 6: Configura firewall UFW**

```bash
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 8080/tcp
ufw --force enable
ufw status
```

Expected: Status active, porte 22, 80, 8080 aperte.

---

### Task 2: Creare il Dockerfile backend

**Files:**
- Create: `backend/Dockerfile`

- [ ] **Step 1: Crea il Dockerfile**

```dockerfile
FROM node:20-slim

# ffmpeg per estrazione frame video
RUN apt-get update && apt-get install -y ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copia package files e installa dipendenze
COPY package*.json ./
RUN npm ci --omit=dev

# Copia prisma schema e genera client
COPY prisma ./prisma
RUN npx prisma generate

# Copia il resto del codice
COPY . .

# Build TypeScript
RUN npx tsc

# Copia face-models nella build
# (già presenti nella cartella, vengono copiati con COPY . .)

EXPOSE 3001

CMD ["node", "dist/index.js"]
```

- [ ] **Step 2: Crea `.dockerignore` nel backend**

```
node_modules
dist
.env
```

- [ ] **Step 3: Verifica build locale (opzionale)**

```bash
cd backend
docker build -t edilflow-backend .
```

Expected: build completa senza errori.

- [ ] **Step 4: Commit**

```bash
git add backend/Dockerfile backend/.dockerignore
git commit -m "feat: add backend Dockerfile for VPS deployment"
```

---

### Task 3: Creare configurazione Nginx

**Files:**
- Create: `nginx/nginx.conf`
- Create: `nginx/Dockerfile`

- [ ] **Step 1: Crea `nginx/nginx.conf`**

```nginx
server {
    listen 80;
    server_name _;

    # Frontend statico
    location / {
        root /usr/share/nginx/html;
        index index.html;
        try_files $uri $uri/ /index.html;
    }

    # Reverse proxy verso backend
    location /api/ {
        proxy_pass http://backend:3001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # Upload video grandi (fino a 500MB)
        client_max_body_size 500M;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }

    # Health check backend passthrough
    location /health {
        proxy_pass http://backend:3001;
    }
}
```

- [ ] **Step 2: Crea `nginx/Dockerfile`**

```dockerfile
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY ../frontend/index.html /usr/share/nginx/html/index.html
```

Nota: il COPY del frontend verrà gestito dal docker-compose con un volume mount, quindi il Dockerfile finale sarà:

```dockerfile
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
```

- [ ] **Step 3: Commit**

```bash
git add nginx/
git commit -m "feat: add Nginx config for reverse proxy and static frontend"
```

---

### Task 4: Creare docker-compose.yml

**Files:**
- Create: `docker-compose.yml` (nella root del progetto)

- [ ] **Step 1: Crea `docker-compose.yml`**

```yaml
services:
  postgres:
    image: postgres:15
    restart: always
    environment:
      POSTGRES_DB: edilflow
      POSTGRES_USER: edilflow
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-edilflow_secret_2026}
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U edilflow"]
      interval: 5s
      timeout: 3s
      retries: 5

  minio:
    image: minio/minio
    restart: always
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: ${MINIO_ROOT_USER:-minioadmin}
      MINIO_ROOT_PASSWORD: ${MINIO_ROOT_PASSWORD:-minioadmin}
    volumes:
      - minio_data:/data

  backend:
    build: ./backend
    restart: always
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      DATABASE_URL: postgresql://edilflow:${POSTGRES_PASSWORD:-edilflow_secret_2026}@postgres:5432/edilflow
      MINIO_ENDPOINT: http://minio:9000
      MINIO_ACCESS_KEY: ${MINIO_ROOT_USER:-minioadmin}
      MINIO_SECRET_KEY: ${MINIO_ROOT_PASSWORD:-minioadmin}
      MINIO_BUCKET: edilflow-videos
      GEMINI_API_KEY: ${GEMINI_API_KEY}
      META_ACCESS_TOKEN: ${META_ACCESS_TOKEN:-}
      PORT: 3001
      NODE_ENV: production
      CORS_ORIGIN: "*"

  nginx:
    image: nginx:alpine
    restart: always
    ports:
      - "80:80"
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./frontend/index.html:/usr/share/nginx/html/index.html:ro
    depends_on:
      - backend

  dozzle:
    image: amir20/dozzle:latest
    restart: always
    ports:
      - "8080:8080"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    environment:
      DOZZLE_USERNAME: ${DOZZLE_USERNAME:-admin}
      DOZZLE_PASSWORD: ${DOZZLE_PASSWORD:-edilflow2026}

volumes:
  postgres_data:
  minio_data:
```

- [ ] **Step 2: Crea `.env.production` nella root**

```env
# Database
POSTGRES_PASSWORD=edilflow_secret_2026

# MinIO
MINIO_ROOT_USER=minioadmin
MINIO_ROOT_PASSWORD=minioadmin

# API Keys
GEMINI_API_KEY=<copiare da backend/.env locale>
META_ACCESS_TOKEN=

# Dozzle (log viewer)
DOZZLE_USERNAME=admin
DOZZLE_PASSWORD=<scelta dall'utente>
```

- [ ] **Step 3: Commit**

```bash
git add docker-compose.yml .env.production
git commit -m "feat: add Docker Compose orchestration for full stack"
```

---

### Task 5: Script backup PostgreSQL

**Files:**
- Create: `scripts/backup-postgres.sh`

- [ ] **Step 1: Crea lo script**

```bash
#!/bin/bash
BACKUP_DIR="/backups/postgres"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
mkdir -p $BACKUP_DIR

# Dump dal container postgres
docker compose -f /root/edilflow-creative/docker-compose.yml exec -T postgres \
  pg_dump -U edilflow edilflow > "$BACKUP_DIR/edilflow_$TIMESTAMP.sql"

# Elimina backup più vecchi di 7 giorni
find $BACKUP_DIR -name "*.sql" -mtime +7 -delete

echo "[$(date)] Backup completato: edilflow_$TIMESTAMP.sql"
```

- [ ] **Step 2: Commit**

```bash
git add scripts/backup-postgres.sh
git commit -m "feat: add PostgreSQL daily backup script"
```

---

### Task 6: Aggiornare il frontend per URL API dinamico

**Obiettivo:** Il frontend deve chiamare le API sullo stesso host (non localhost:3001).

**Files:**
- Modify: `frontend/index.html`

- [ ] **Step 1: Cerca tutte le occorrenze di `localhost:3001` nel frontend**

```bash
grep -n "localhost:3001" frontend/index.html
```

- [ ] **Step 2: Sostituisci con URL relativo**

Cambiare la variabile `API_BASE` (o equivalente) da:
```javascript
const API_BASE = 'http://localhost:3001';
```
a:
```javascript
const API_BASE = window.location.hostname === 'localhost' 
  ? 'http://localhost:3001' 
  : '';
```

Questo fa sì che:
- In locale: continua a usare `http://localhost:3001`
- Sul server: usa URL relativi (`/api/...`), che Nginx proxya al backend

- [ ] **Step 3: Verifica in locale che funziona ancora**

Apri `frontend/index.html` nel browser, controlla che le API rispondono.

- [ ] **Step 4: Commit**

```bash
git add frontend/index.html
git commit -m "feat: dynamic API base URL for local and production"
```

---

### Task 7: Deploy sul server

**Obiettivo:** Clonare il repo sul server, configurare e avviare tutto.

- [ ] **Step 1: Connetti al server**

```bash
ssh root@69.62.116.31
```

- [ ] **Step 2: Clona il repository**

```bash
cd /root
git clone <repo-url> edilflow-creative
cd edilflow-creative
```

Se il repo è privato o non su GitHub, alternativa — copiare i file via scp:
```bash
scp -r /Users/sebastiano/Desktop/edilflow-creative root@69.62.116.31:/root/edilflow-creative
```

- [ ] **Step 3: Crea il file `.env` nella root del progetto sul server**

```bash
cp .env.production .env
nano .env  # inserisci GEMINI_API_KEY e DOZZLE_PASSWORD reali
```

- [ ] **Step 4: Avvia tutto con Docker Compose**

```bash
cd /root/edilflow-creative
docker compose up -d --build
```

Expected: tutti e 5 i container avviati. Verificare con:
```bash
docker compose ps
```

Tutti devono mostrare stato `Up`.

- [ ] **Step 5: Esegui migrazione database**

```bash
docker compose exec backend npx prisma migrate deploy
```

Expected: migrazioni applicate senza errori.

- [ ] **Step 6: Crea il bucket MinIO**

```bash
docker compose exec minio mc alias set local http://localhost:9000 minioadmin minioadmin
docker compose exec minio mc mb local/edilflow-videos 2>/dev/null || true
```

Se `mc` non è nel container MinIO, alternativa via curl:
```bash
# Il backend crea il bucket automaticamente al primo upload se configurato per farlo.
# Altrimenti, installare mc sul server:
curl -O https://dl.min.io/client/mc/release/linux-amd64/mc
chmod +x mc
./mc alias set local http://localhost:9000 minioadmin minioadmin
./mc mb local/edilflow-videos
```

- [ ] **Step 7: Verifica che EdilFlow funziona**

```bash
curl http://localhost/health
```

Expected: risposta JSON dal backend.

Poi apri nel browser: `http://69.62.116.31`
Expected: interfaccia EdilFlow visibile.

- [ ] **Step 8: Verifica Dozzle (log viewer)**

Apri nel browser: `http://69.62.116.31:8080`
Expected: login page di Dozzle. Accedi con le credenziali scelte.

---

### Task 8: Configurare backup automatico

- [ ] **Step 1: Rendi lo script eseguibile e configura cron**

```bash
chmod +x /root/edilflow-creative/scripts/backup-postgres.sh
mkdir -p /backups/postgres

# Aggiungi cron job per le 3:00 di notte
(crontab -l 2>/dev/null; echo "0 3 * * * /root/edilflow-creative/scripts/backup-postgres.sh >> /var/log/backup.log 2>&1") | crontab -
```

- [ ] **Step 2: Testa il backup manualmente**

```bash
/root/edilflow-creative/scripts/backup-postgres.sh
ls -la /backups/postgres/
```

Expected: file `.sql` creato nella directory.

---

### Task 9: Test finale end-to-end

- [ ] **Step 1: Verifica tutti i container running**

```bash
docker compose ps
```

Expected: 5 container tutti `Up`.

- [ ] **Step 2: Verifica frontend carica**

```bash
curl -s http://localhost | head -5
```

Expected: HTML del frontend.

- [ ] **Step 3: Verifica API risponde**

```bash
curl http://localhost/health
curl http://localhost/api/videos
```

Expected: risposte JSON valide.

- [ ] **Step 4: Verifica Dozzle accessibile**

```bash
curl -s -o /dev/null -w "%{http_code}" http://localhost:8080
```

Expected: `200` o `401` (login required).

- [ ] **Step 5: Verifica firewall**

```bash
ufw status
```

Expected: solo porte 22, 80, 8080 aperte.

- [ ] **Step 6: Test da browser esterno**

Apri da qualsiasi dispositivo: `http://69.62.116.31`
Expected: EdilFlow funzionante, caricamento video, visualizzazione libreria.
