# Video Multi-USP Design

Data: 2026-06-02

## Obiettivo

Permettere a un Video di avere più USP (relazione many-to-many) invece di una sola. Le USP si possono solo selezionare da quelle esistenti — niente creazione di nuove USP dal form video.

## Database

- Rimuovere `uspId` / `usp` (FK diretta) dal modello Video
- Aggiungere relazione many-to-many implicita `usps USP[]` su Video e `videos Video[]` su USP (Prisma crea `_VideoUSPs`)
- Migrazione dati: i video con `uspId` valorizzato vengono migrati nella tabella ponte

## Backend

- API `/api/videos`: restituisce `usps: [{id, label}]` (array) invece di `usp: {id, label}` (singolo)
- API `/api/videos/:id/confirm`: accetta `uspIds: string[]` invece di `uspId: string`
- Analisi Gemini: può suggerire più USP candidate
- Rimuovere qualsiasi logica di creazione USP inline dal flusso video

## Frontend

- Libreria: mostra più badge USP per video
- Filtro USP: filtra per "contiene almeno una di queste USP"
- Review/edit video: multi-select USP (solo selezione, no creazione)
- Rimuovere il tasto/logica "crea nuova USP" dal form video

## KPI

- La tabella KPI mantiene il suo `uspId` singolo — non cambia. I KPI sono per singola USP per riga.

## Migrazione dati esistenti

- I 22 video con `uspId` vengono migrati: per ognuno si crea una riga in `_VideoUSPs`
- Dopo la migrazione, la colonna `uspId` viene rimossa
