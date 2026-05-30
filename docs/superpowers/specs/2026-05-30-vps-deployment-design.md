# EdilFlow Creative — VPS Deployment Design

Data: 2026-05-30

## Obiettivo

Deployare l'intera applicazione EdilFlow Creative su un VPS Hostinger, accessibile via browser tramite IP pubblico. Il sistema deve supportare 10+ utenti contemporanei e permettere a Claude di operare sul server (modifiche codice, log, analisi dati) quando richiesto dall'utente via chat.

## Infrastruttura

### VPS
- **Provider**: Hostinger
- **Piano**: KVM 2 (~$8.99/mese)
- **Specs**: 2 vCPU, 8GB RAM, 100GB NVMe SSD
- **OS**: Ubuntu 24.04 LTS
- **Protocollo**: HTTP (no HTTPS per ora)
- **Accesso**: IP diretto (`69.62.116.31`), nessun dominio

### Container Docker Compose

Tutti i servizi girano in container Docker, orchestrati da un singolo file `docker-compose.yml`.

| Container  | Immagine               | Porta interna | Porta esterna | Ruolo                              |
|------------|------------------------|---------------|---------------|------------------------------------|
| `nginx`    | nginx:alpine           | 80            | 80            | Frontend statico + reverse proxy   |
| `backend`  | build da Dockerfile    | 3001          | nessuna       | API Express                        |
| `postgres` | postgres:15            | 5432          | nessuna       | Database                           |
| `minio`    | minio/minio            | 9000          | nessuna       | Storage video/foto S3-compatibile  |
| `dozzle`   | amir20/dozzle          | 8080          | 8080          | Log viewer web                     |

### Rete

- Solo `nginx` (porta 80) e `dozzle` (porta 8080) sono esposti al pubblico
- PostgreSQL, MinIO e Backend comunicano solo sulla rete interna Docker
- SSH (porta 22) aperta per accesso remoto

## Flusso richieste

```
Browser utente
    |
    v
  Nginx (:80)
    |
    |-- /api/*  -->  Backend (:3001)  -->  PostgreSQL (:5432)
    |                                 -->  MinIO (:9000)
    |
    |-- /*      -->  frontend/index.html (file statico)
```

## Sicurezza

### Firewall (UFW)
- Porta 22: SSH (accesso Claude/admin)
- Porta 80: HTTP (EdilFlow)
- Porta 8080: Dozzle (protetto con username/password)
- Tutto il resto: chiuso

### Dozzle
- Protetto con autenticazione username/password
- L'utente sceglie le credenziali durante il setup

### SSH
- Accesso con password root di Hostinger
- Upgrade a chiave SSH possibile in futuro (non urgente)

## Backup

### Database PostgreSQL
- Dump automatico giornaliero alle 03:00 (cron job)
- Retention: 7 giorni (i backup più vecchi vengono eliminati)
- File salvati in `/backups/postgres/` sul server
- Ripristino: `psql < backup.sql` (~5 min)

### MinIO (video/foto)
- I dati MinIO sono su un volume Docker persistente
- Nessun backup automatico per ora (i video originali non sono critici)
- Backup manuale possibile su richiesta

## Aggiornamenti codice

1. Modifica fatta localmente o direttamente sul server via SSH
2. Rebuild container backend: `docker compose build backend && docker compose up -d backend`
3. Frontend: copia del file `index.html` aggiornato nel volume Nginx
4. Downtime massimo: ~30 secondi per il backend, 0 per il frontend

## Accesso Claude

- L'utente apre una chat con Claude e fornisce IP + password SSH
- Claude si connette via SSH ed esegue le operazioni richieste:
  - Modifiche al codice (edit file + rebuild container)
  - Controllo log (`docker compose logs`)
  - Analisi dati (query PostgreSQL dirette)
  - Restart servizi (`docker compose restart`)
  - Controllo stato (`docker compose ps`, `df -h`, `free -m`)

## Restart automatico

- Tutti i container hanno `restart: always` in docker-compose.yml
- Se il VPS si riavvia (manutenzione Hostinger), Docker riparte e con lui tutti i servizi

## Cosa serve dall'utente

1. ~~Acquistare VPS Hostinger KVM 2 con Ubuntu 24.04~~ FATTO
2. Fornire IP pubblico + password root a Claude in chat
3. Scegliere username/password per Dozzle (log viewer)

## Cosa NON è incluso in questo deployment

- HTTPS / certificato SSL (aggiungibile in futuro con Let's Encrypt)
- Dominio personalizzato (aggiungibile puntando un DNS all'IP)
- CI/CD automatico (per ora deploy manuale via SSH)
- Monitoring avanzato (Dozzle copre i log, metriche CPU/RAM controllabili via SSH)
