# EdilFlow Creative — Brief di Progetto

> **Nota per Claude Code:** Questo è un **brief di requisiti**, non un piano operativo.
> Leggi tutto, poi rispondimi con la tua analisi: cosa ho capito di aver bisogno, quali domande ho, quale architettura propongo. Non iniziare a sviluppare nulla fino a quando non avrò approvato.

---

## 1. Chi sono e cosa faccio

Gestisco un'agenzia di marketing che si occupa di **Meta Ads** per clienti del settore **serramentisti italiani** (aziende che vendono infissi, finestre, porte).

Ho **decine di clienti**, ciascuno con il proprio ad account Meta. Le creatività video che uso sono **riutilizzate tra più clienti**, ma con regole precise (vedi sezione "Regole di business").

---

## 2. Il problema che voglio risolvere

Attualmente non ho un sistema per:
- Tracciare quali video uso per quali clienti
- Riconoscere se un video è già stato usato (duplicati)
- Sapere chi sono gli attori presenti nei video
- Capire quale messaggio/value proposition (UISP) sto comunicando
- Gestire conflitti tra clienti in zone geografiche sovrapposte
- Analizzare le performance dei video per ricavare insight strategici

Voglio costruire **EdilFlow Creative**, un tool che mi permetta di centralizzare e automatizzare tutto questo.

---

## 3. Cosa deve fare il tool (in poche parole)

1. **Analizzare automaticamente video pubblicitari** usando un'AI (Gemini)
2. **Compilare una "scheda video"** con tutti i metadati rilevanti
3. **Gestire un database** di video, attori, clienti, UISP
4. **Rilevare duplicati** e segnalarmi conflitti
5. (Fase 2) **Calcolare KPI** dalle Meta Ads API
6. (Fase 3) **Suggerire ottimizzazioni** basate sui dati

---

## 4. Concetti chiave del business

### 4.1 Video
- Sono **video verticali** (formato 4:5 o 9:16) per Meta Ads
- Durata tipica: 30-90 secondi
- Stessi video possono essere usati su più ad account di clienti diversi

### 4.2 Attori
- Sono persone reali che recitano nei video
- Ogni attore ha: **nome, ID, sesso, regione di provenienza (facoltativa)**
- Non ho foto degli attori nel database — Gemini deve riconoscerli **dai video stessi**
- Stesso attore può apparire in più video

### 4.3 UISP (Unique Selling Proposition)
- È il messaggio principale del video (es: "Risparmio economico", "Urgenza", "Qualità")
- Definisco io una lista predefinita di UISP nel tool
- Gemini deve **scegliere** dalla lista, non inventare
- Ogni UISP ha una **descrizione** che aiuta Gemini a riconoscerla

### 4.4 Clienti
- Ogni cliente = un ad account Meta
- Ogni cliente ha una **zona geografica di sponsorizzazione** (raggio nel targeting Meta)
- Più clienti possono usare lo stesso video, MA con regole (vedi sotto)

### 4.5 Stagionalità
- Alcuni video sono adatti a tutte le stagioni, altri solo ad alcune
- Esempio: "Risparmio sui riscaldamenti" → solo inverno
- Gemini deve determinare la stagionalità dall'analisi visiva (abbigliamento, ambienti, messaggi)

---

## 5. Regole di business (CRITICHE)

### 5.1 Conflitti geografici
- Se due clienti hanno **zone di targeting geografico sovrapposte**:
  - ❌ NON possono usare lo **stesso identico video**
  - ⚠️ NON dovrebbero usare gli **stessi attori** (ma è ammessa eccezione manuale)
- Se le zone NON si sovrappongono → nessun problema, posso riutilizzare tutto

### 5.2 Deduplicazione video
- Quando carico un nuovo video, il tool deve verificare se esiste già nel database
- Se trova un match → mi avvisa e mi chiede:
  - **Confronta** (mostra entrambi i video)
  - **Salva comunque** (forza inserimento)
  - **Revisione manuale** (mette in coda di approvazione)

---

## 6. Scheda video — Struttura dati

Ogni video nel database deve avere:

| Campo | Tipo | Origine | Note |
|---|---|---|---|
| `VIDEO_ID` | univoco | auto | Hash o UUID |
| `NOME_VIDEO` | string | upload | Nome file originale |
| `DESCRIZIONE` | string | **Gemini** | Descrizione narrativa della scena |
| `ATTORI` | array IDs | **Gemini** | Riconoscimento dal video, match con DB attori |
| `UISP` | enum | **Gemini** | Scelta dalla lista predefinita |
| `STAGIONALITÀ` | array | **Gemini** | 1-4 stagioni applicabili |
| `DATA_CARICAMENTO` | datetime | auto | Timestamp upload |
| `DURATA` | int (sec) | auto | Lunghezza video |
| `CLIENTI_ASSOCIATI` | array IDs | manuale | Quali clienti usano questo video |

---

## 7. Database necessari

1. **DB Video/Creative** → schede video complete
2. **DB Attori** → anagrafica attori (nome, ID, sesso, regione)
3. **DB UISP** → lista UISP con descrizioni
4. **DB Clienti** → ad account, zona geografica targeting
5. **DB KPI** → metriche performance (Fase 2)

---

## 8. Fonti dati esterne

### 8.1 Meta Marketing API (FUNZIONANTE — proof of concept verificato)

Ho già fatto test funzionanti con la Graph API di Meta. Posso recuperare:

**Lista ads attivi di un ad account:**
```
GET /v25.0/act_{AD_ACCOUNT_ID}/ads?fields=id,name,status,creative{id,name,object_story_id}
```

**Lista video caricati nell'account (con URL diretto scaricabile):**
```
GET /v25.0/act_{AD_ACCOUNT_ID}/advideos?fields=id,source,title,status
```

Il campo `source` restituisce un URL `.mp4` direttamente scaricabile.

**Esempio reale di response** (testato il 16/05/2026 sull'account `act_949988901011454`):
```json
{
  "id": "1779924026780530",
  "source": "https://scontent.ftia5-1.fna.fbcdn.net/.../video.mp4?...",
  "title": "Auto_Cropped_AR_4_X_5_DCO_no hook - gruppo acquisto 1 (Arona).mp4",
  "status": {
    "video_status": "ready",
    "publishing_phase": {
      "status": "complete",
      "publish_status": "published",
      "publish_time": "2026-05-14T08:40:07+0000"
    }
  }
}
```

⚠️ Gli URL `source` hanno scadenza (parametro `oe=` nell'URL). Quando si scarica il video, va fatto subito o ri-richiesto l'URL.

### 8.2 Gemini API (da configurare)
- Userò **Gemini 3.1 Pro** per l'analisi video
- Ha video nativo, costo dimezzato rispetto a GPT-5.5, temporal reasoning forte
- Mi creerò io la chiave API quando serve

---

## 9. Cosa NON deve fare l'AI

- ❌ Inventare attori che non sono nel database (deve solo riconoscere o segnalare "nuovo attore?")
- ❌ Inventare UISP fuori dalla lista che fornisco
- ❌ Gestire i conflitti geografici (li gestisce il tool meccanicamente, non l'AI)
- ❌ Calcolare KPI (è elaborazione dati, non AI)

L'AI serve **SOLO** per:
- Analisi video → compilazione scheda
- (Fase 3) Suggerimenti strategici basati sui dati

---

## 10. Modalità di caricamento video

Il tool deve supportare **entrambe** le modalità:

1. **File locale** → upload diretto dal computer (drag & drop o select)
2. **URL Meta Ads** → l'utente incolla l'URL `source` recuperato via API, il tool scarica il video

---

## 11. Volumi previsti

- **Test iniziale:** ~30 video
- **Scala target:** centinaia di video, decine di clienti, decine di attori
- L'architettura deve essere **scalabile** dal primo giorno (non da rifattorizzare dopo)

---

## 12. Ambiente di sviluppo

- **Fase test:** locale sul mio PC (Mac)
- **Fase produzione:** VPS (mi prenderò io più avanti — sto già usando Hostinger KVM 4)
- Database: preferenze flessibili, ma deve essere **portabile** da locale a VPS senza dolori

---

## 13. Cosa è importante per me come committente

### 13.1 Qualità del codice
- ❌ **NO codice "fatto alla cazzo"** — voglio production-ready
- ✅ Backend modulare, ben strutturato, documentato
- ✅ Frontend separato, pulito, scalabile
- ✅ Se un giorno vendo il tool o lo passo a un dev esterno, deve essere **leggibile e mantenibile**

### 13.2 Architettura
- Modulare (componenti indipendenti)
- Scalabile (da 30 a migliaia di video)
- Testabile

### 13.3 Metodologia di lavoro (importante!)
Sono **approval-driven**. Voglio:
- Conferma di aver capito **prima** di partire
- Proposte di architettura **prima** di implementare
- Iterazione collaborativa, non esecuzione unilaterale

Quando ti chiedo qualcosa, prima:
1. Ripeti cosa hai capito
2. Proponi come faresti
3. Aspetta mio OK
4. Solo dopo esegui

---

## 14. Funzionalità del tool — Sintesi

### Fase 1 (questa, da fare ora)
- [ ] Upload video (file locale + URL)
- [ ] Analisi automatica con Gemini
- [ ] Compilazione scheda video
- [ ] Riconoscimento attori dal database
- [ ] Selezione UISP dalla lista
- [ ] Determinazione stagionalità
- [ ] Rilevamento duplicati
- [ ] Database video, attori, clienti, UISP
- [ ] Frontend per visualizzare, modificare, esportare schede
- [ ] Associazione manuale video → clienti
- [ ] Warning su conflitti geografici

### Fase 2 (dopo)
- [ ] Integrazione Meta Ads Insights API
- [ ] Calcolo KPI per: cliente, video, attore, UISP, area geografica
- [ ] Dashboard performance
- [ ] Export dati (JSON/CSV)

### Fase 3 (ultima)
- [ ] AI suggerimenti strategici (es: "questo attore performa meglio in questa zona")
- [ ] Predizioni performance per nuove combinazioni
- [ ] Recommendation engine

---

## 15. Cosa NON ho ancora deciso (te lo chiedo a te)

1. **Stack tecnico backend** (Python? Node.js? Altro?) → proponi tu il migliore per questo caso
2. **Stack tecnico frontend** (React? Vue? Vanilla? Framework UI?) → proponi tu
3. **Database** (SQLite per partire? PostgreSQL diretto? Altro?) → proponi tu, considerando portabilità VPS
4. **Architettura generale** (monolite? microservizi? serverless?) → proponi tu, considerando che parto da solo
5. **Hosting video** (locale? S3? Minio?) → proponi tu, considerando che ho già usato Minio su Hostinger
6. **UI framework** (shadcn/ui? Material? Tailwind raw?) → proponi tu
7. **Stato del frontend** (con quale logica gestire stato globale?) → proponi tu

---

## 16. Cosa mi aspetto da te (Claude Code)

**Primo messaggio di risposta:**
1. Riassumi cosa hai capito che mi serve
2. Fai le domande che ti rimangono per chiarire
3. Proponi un'architettura tecnica (stack, struttura, moduli)
4. Proponi una roadmap di sviluppo (cosa prima, cosa dopo)
5. **NON iniziare a scrivere codice fino a quando non avrò approvato**

Dopo la mia approvazione:
- Inizieremo dal **mockup UI** (frontend mockup approvato prima di buildare backend)
- Poi struttura backend
- Poi integrazione Gemini
- Poi integrazione Meta API
- Poi iterazione

---

## 17. Riferimenti utili

- Test funzionante Meta Ads API: vedi sezione 8.1
- Ad account di test: `act_949988901011454`
- Stack già usato in altri progetti (familiarità): Next.js, Node.js, PostgreSQL, shadcn/ui, Prisma, Docker, Hostinger VPS

---

**Fine del brief. Aspetto la tua analisi.**
