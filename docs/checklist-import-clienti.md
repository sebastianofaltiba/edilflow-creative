# Checklist Import Clienti EdilFlow

Per ogni cliente, seguire tutti i passaggi in ordine e spuntare.
Se un dato non è presente su Asana, CHIEDERE all'utente prima di andare avanti.

---

## Passaggi per cliente

### 1. Leggere TUTTO il task Asana del cliente
- [ ] Aprire il task Asana e leggere OGNI campo custom e le note
- [ ] Estrarre TUTTI i dati disponibili prima di procedere

### 2. Creazione cliente in EdilFlow
- [ ] Nome cliente = nome task Asana (NON dall'ad account)
- [ ] POST /api/clienti con `nome`

### 3. Compilare TUTTI i campi del cliente (da Asana)

Campi DB disponibili — per ognuno cercare il valore su Asana:

| Campo DB | Campo Asana | Note |
|----------|------------|------|
| `referente` | "Nome titolare" | |
| `indirizzo` | Nelle note ("Zone: ...") | Indirizzo o zona di lavoro |
| `raggioKm` | Nelle note ("Zone: ... +XXkm") | Raggio in km |
| `budgetGiornaliero` | Nelle note ("Budget gg ads: ...") | Convertire in €/giorno |
| `setter` | Custom field "Setter" | |
| `obiettivoAppuntamenti` | Nelle note ("Obiettivo appuntamenti: ...") | Controllare aggiornamenti nelle call notes |
| `orariAppuntamenti` | Nelle note ("Orari appuntamenti: ...") | JSON string con giorni e fasce orarie |
| `durataAppuntamenti` | Nelle note (durata app) | |
| `distanzaAppuntamenti` | Nelle note (spostamento) | |
| `metaAdAccountId` | Fornito dall'utente | Formato `act_XXXXX` |
| `metaAdAccountName` | Nome ad account da Meta API | |
| `uspIds` | Nelle note ("USPs: ...") | Array UUID, confrontare con USP in DB |
| `latitude/longitude` | Geocoding dall'indirizzo | Il backend lo fa automaticamente |

- [ ] Compilare OGNI campo — se un dato manca su Asana, **chiedere all'utente**
- [ ] Verifica: rileggere task Asana e DB fianco a fianco, nessun campo deve restare vuoto se il dato esiste

### 4. Rinomina campagne
- [ ] Verificare TUTTE le campagne: formato `Edilflow [YYYY/MM/DD] DCT | Lead | CBO | {body name}`
- [ ] Rinominare quelle non conformi

### 5. Rinomina adset
- [ ] Verificare TUTTI gli adset: formato `Form | Broad | age | Ita | address | Xkm` (pipe PRIMA di km!)
- [ ] Rinominare quelli non conformi

### 6. Rinomina ads (TUTTE — attive E paused)
- [ ] Formato: `{hook name} - {body name}` oppure `no hook - {body name}`
- [ ] **Numero PRIMA del nome** (es. "2 mista" NON "mista 2")
- [ ] Verificare OGNI singola ad, non solo le attive
- [ ] Controllare che la nomenclatura sia coerente con la libreria video
- [ ] Se dubbi, chiedere all'utente PRIMA di rinominare

### 7. Sync campagne in EdilFlow
- [ ] Triggerare la sync delle campagne nel DB (API o apertura scheda cliente)

### 8. Import video mancanti
- [ ] Elencare TUTTI i body name dalle ads (da nomenclatura)
- [ ] Confrontare con la libreria video esistente
- [ ] Per ogni body mancante: importare via `link-by-fb-video` o download+upload
- [ ] **Rinominare** SUBITO i video importati con il nome body corretto (numero prima!)
- [ ] Verificare che OGNI video abbia il nome corretto dopo l'import
- [ ] Settare `metaFbVideoId` sui video importati manualmente

### 9. Link campagne → video
- [ ] Per ogni campagna, linkare al video body corrispondente (match per nomenclatura)
- [ ] Campagne single-body: link diretto
- [ ] Campagne multi-body (DCT con più body): scegliere il body principale
- [ ] Verificare che NESSUNA campagna resti in stato "pending"

### 10. Verifica finale completa
- [ ] Rileggere task Asana → tutti i dati trasferiti?
- [ ] Tutti i nomi video in libreria sono corretti?
- [ ] Tutte le campagne linkate (0 pending)?
- [ ] Tutte le ads rinominate correttamente?
- [ ] metaAdAccountName impostato?
- [ ] USP tutte presenti?

---

## Stato clienti

| # | Cliente (Asana) | Ad Account ID | Stato |
|---|----------------|---------------|-------|
| 1 | CE.MAX 2020 SRL (Nusco Roma) | 2352531138556659 | ✅ Completato |
| 2 | COMEA SERRAMENTI SRL | 1393171088891175 | ✅ Completato |
| 3 | Conti Serramenti SRL | 1871503380470525 | ✅ Completato |
| 4 | DECO INFISSI S.r.l. | 948358034442005 | ✅ Completato |
| 5 | DG ENERGY SOLUTION SRL | 1244364031184977 | ✅ Completato |
| 6 | Door Casa | 101042066933861 | ✅ Completato |
| 7 | F.lli Moroni srl | 1252083590467239 | ✅ Completato |
| 8 | BS Porte | — | ⏳ Video import pendente |
| 8 | Ares SRL | 2484655868653224 | ⬜ Da fare |
| 9 | Negrelli | 657385009594331 | ⬜ Da fare (particolare) |
