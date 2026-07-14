# CRM Edilflow — Design Spec

Data: 2026-07-10
Stato: da rivedere con l'utente prima di passare al piano di implementazione

> **⚠️ Stato implementazione (luglio 2026): NON implementato.** Questo documento descrive una
> visione futura (CRM lead-management completo). Il lavoro fatto finora su `web/` è solo la
> migrazione 1:1 del sistema esistente (sezione 3 qui sotto) su Vercel/Supabase — nessuna
> funzionalità di questo spec oltre a quella è stata costruita. Vedi
> [`docs/HANDOFF.md`](../HANDOFF.md) sezione 9 per il dettaglio di cosa esiste già come
> fondamenta (ruoli RLS, tabella `pods` minimale) e cosa manca del tutto (lead, calendar,
> pagamenti, dashboard per ruolo, business metrics).

## 1. Obiettivo

Piattaforma esterna per un'agenzia di marketing verticale su serramenti/infissi. Il nome del progetto è "Edilflow". L'agenzia genera lead per aziende clienti (installatori di serramenti) tramite Meta Ads, li qualifica telefonicamente, fissa sopralluoghi, e il cliente (l'azienda di serramenti) chiude la vendita in autonomia. La piattaforma deve tracciare l'intero funnel, gestire la produzione/rotazione delle creatività pubblicitarie con esclusività geografica tra clienti vicini, gestire il ciclo contrattuale/pagamenti dei clienti, e dare a ogni figura coinvolta una dashboard su misura.

Esiste già un sistema parziale in produzione (non citato per nome in questo documento, di seguito "il sistema esistente") che copre SOLO la parte di libreria creativa e gestione campagne Meta lato advertiser. Questo spec descrive come **estenderlo**, non come ripartire da zero.

## 2. Stack tecnico

- Frontend: Next.js (App Router)
- Backend/DB/Auth: Supabase (Postgres, Auth, Row Level Security per isolamento multi-cliente e multi-ruolo)
- Hosting: Vercel
- Integrazioni esterne: Meta Marketing API (lettura insights + gestione campagne) e Meta Lead Ads webhook, Google Calendar API (OAuth per cliente + creazione eventi)

## 3. Sistema esistente da estendere

Il sistema attuale ha queste sezioni, già funzionanti, da mantenere e integrare (non riscrivere da zero):

- **Hook**: libreria clip di apertura video, ciascuna collegata a un video "Body" padre.
- **Body**: libreria video principali, taggati per USP, stagione, attori. Mostra metriche aggregate (risultati, CPL, CTR, speso, click) e numero di clienti che lo stanno usando.
- **Attori**: anagrafica talent (nome, sesso, accento/pronuncia regionale, numero video).
- **USP**: tag di posizionamento/angolo di vendita (es. Finanziamento, Gruppo d'acquisto, Posa certificata, Sconti), con descrizione e conteggio video.
- **Clienti**: scheda cliente con referente, PM assegnato, indirizzo, raggio operativo (km), zone operative (a raggio o a provincia), budget giornaliero/mensile, setter assegnato, obiettivo appuntamenti, durata/distanza appuntamenti, orari disponibilità per commerciale (più commerciali per cliente), USP applicabili, account pubblicitario Meta collegato (con prefisso campagne per account condivisi), tabella campagne sincronizzate da Meta (stato con toggle ON/OFF che scrive su Meta, budget/g, speso, click, CTR, risultati, CPL, appuntamenti, CPA), e un motore "video suggeriti" che classifica le creatività migliori per quel cliente per €/lead, con opzioni per ignorare raggio/USP o escludere lo stesso attore già usato nel raggio.
- **Impostazioni**: token Meta Access Token (permessi `ads_read` + `business_management`), validato via Graph API Explorer.

## 4. Ruoli & permessi

Sei ruoli:

| Ruolo | Visibilità | Permessi chiave |
|---|---|---|
| **Owner** | Tutto | Full control, billing, impostazioni globali (token Meta, ecc.) |
| **Admin** | Tutto | Come owner ma senza billing/impostazioni account |
| **PM (delivery manager)** | Solo clienti del proprio pod | Crea/onboarda account cliente, inserisce rate pagamento, monitora funnel e anomalie, interviene sui clienti del pod, backup su aggiornamento stato lead se il cliente non lo fa |
| **Advertiser** | Solo clienti del proprio pod | Gestisce creatività/campagne Meta dei clienti assegnati (v1: sola lettura metriche + toggle ON/OFF campagna esistente; NON crea nuove campagne in v1) |
| **Setter** | Solo clienti del proprio pod | Vede e aggiorna i lead dei clienti assegnati (fasi chiamata → fissato); alla marcatura "Fissato" il sistema crea l'evento sul Google Calendar del cliente |
| **Cliente** | Solo i propri dati | Vede propria dashboard e CRM lead, aggiorna stato presentato/accettato + importo, autorizza (OAuth) accesso al proprio Google Calendar in onboarding |

**Pod**: unità organizzativa = {1 advertiser, 1 setter, 1 PM} assegnati a un insieme fisso di clienti. Un cliente appartiene a un solo pod. Autenticazione: email + password via Supabase Auth, nessun self-signup pubblico. Gli account cliente sono creati dal PM in fase di onboarding (non self-service). Gli account staff sono creati da owner/admin.

## 5. Modello dati (nuove tabelle, oltre a quelle esistenti per hook/body/attori/usp/clienti)

- **`pods`**: id, nome
- **`users`**: id (auth.users), ruolo (enum: owner/admin/pm/advertiser/setter/cliente), pod_id (nullable per owner/admin), cliente_id (solo per ruolo cliente)
- **`clienti`** (estende tabella esistente):
  - + pod_id
  - + retainer_mensile (€, per fatturato agenzia)
  - + lat/lon (geocoded da indirizzo)
  - + data_attivazione, data_disattivazione (per calcolo churn)
  - + data_inizio_contratto, durata_contratto_mesi, data_scadenza_contratto
  - + stato_rinnovo (enum: in corso / rinnovato / perso / in onboarding)
  - + google_calendar_connesso (bool), google_calendar_refresh_token
- **`leads`**:
  - cliente_id (FK)
  - creativita_id (FK a Body, per attribuzione — da Meta Lead Ads campaign/ad tracking)
  - nome_cognome, telefono, email
  - data_ingresso (auto, da webhook Meta)
  - data_contatto (datetime, settata dal setter)
  - risposta (enum: sì/no)
  - esito_chiamata (enum: Fissato, Richiamare, Non interessato, Numero errato, Non risposto, Non in target)
  - note_contatto (text)
  - data_appuntamento (datetime)
  - google_calendar_event_id (creato automaticamente quando esito_chiamata = Fissato)
  - presentato (enum: sì/no/disdetto)
  - esito_sopralluogo (enum: Preventivo accettato, Preventivo non accettato, Preventivo non presentato, In trattativa)
  - importo (decimal, valore accettato)
  - note_sopralluogo (text)
  - aggiornato_da (FK users, per tracciare se ha aggiornato il cliente o il PM come backup)
- **`creativita_metriche`**: snapshot per creatività × cliente × giorno — spesa, impression, reach, click, CTR, CPC, CPM, hook3s%, hold50%, lead (da Meta), appuntamenti/show/chiusure/incassato (calcolati da `leads`)
- **`rate_pagamento`**: cliente_id (FK), numero_rata, importo, data_scadenza, stato (da pagare / pagata / scaduta), data_pagamento (nullable) — inserite dal PM, usate per cash flow agenzia e alert scadenze

## 6. Funnel lead & CRM

Stadi tracciati, con percentuale di conversione step-to-step calcolata automaticamente:

```
Lead (da Meta) → Chiamato → Risposto (%risposta = risposte/chiamate)
→ Fissato (%fissaggio = fissati/risposte) → Presentato sopralluogo (%presentazione = presentati/fissati)
→ Accettato (%CR = accettati/presentati) → Importo (valore tot/medio accettato)
```

Metriche derivate: numero lead, numero chiamati, numero fissati, numero presentati, numero accettati, valore totale/medio accettato, lifetime value cliente, media sopralluoghi/settimana, ROAS, costo per lead, costo per sopralluogo (= costo di acquisizione).

**Chi aggiorna cosa**: il setter compila i campi fino a "data appuntamento". Da "presentato" in poi (presentato, esito sopralluogo, importo) è responsabilità del **cliente**; se il cliente non lo fa, il PM aggiorna come backup (campo `aggiornato_da` traccia chi).

**Ingresso lead**: automatico via webhook Meta Lead Ads → insert in `leads` con `creativita_id` per attribuzione. Nessun inserimento manuale in v1.

**Google Calendar**: quando il setter marca un lead come "Fissato" (con `data_appuntamento` valorizzata), il sistema crea automaticamente un evento sul Google Calendar del cliente (collegato via OAuth in onboarding). Richiede il cliente abbia autorizzato l'accesso; se non ancora autorizzato, l'appuntamento resta solo nel CRM con alert per il PM di sollecitare il collegamento.

**Notifiche nuovo lead**: v1 = nessuna notifica push, il setter vede il lead aprendo la piattaforma (lista ordinata per data_ingresso). Notifiche real-time (WhatsApp/Slack/in-app) sono v2, deferred.

## 7. Onboarding cliente (a cura del PM)

Form compilato dal PM (non self-service dal cliente) al momento dell'attivazione di un nuovo cliente. Campi: ragione sociale, referente, indirizzo (con geocoding automatico a lat/lon), raggio operativo km o zone a provincia, budget giornaliero/mensile, retainer mensile e piano rate (per fatturato/cash flow agenzia), durata contratto e data scadenza, obiettivo appuntamenti, durata/distanza appuntamenti, orari disponibilità commerciali, USP applicabili, pod assegnato (setter/advertiser/PM), account pubblicitario Meta da collegare, autorizzazione OAuth Google Calendar del cliente.

Al salvataggio, il sistema calcola immediatamente la lista di creatività eleggibili per quel cliente (vedi sezione 8) così l'advertiser può lanciare da subito.

## 8. Motore di esclusività geografica delle creatività

Principio cardine: due clienti la cui zona operativa si sovrappone (stesso raggio o provincia confinante) non devono usare la stessa creatività — per non generare conflitto/sovrapposizione di messaggio pubblicitario tra loro.

Meccanica (esiste già nel sistema attuale come "video suggeriti", da mantenere e generalizzare):
- Ogni cliente ha lat/lon + raggio operativo.
- Al momento di scegliere una creatività per un cliente, il sistema calcola l'overlap geografico con tutti gli altri clienti attivi e esclude le creatività già usate da quelli in overlap.
- Filtri secondari (non geografici, meno prioritari): USP applicabile, stagione, attore (con opzione "escludi stesso attore nel raggio"), opzione "includi già usati" per bypassare l'esclusione se necessario.
- Output: lista ordinata di creatività eleggibili, ordinate per performance storica (vedi sezione 9).

## 9. Classifica creatività & diagnosi automatica

**Dati per creatività** (aggregati su tutti i clienti che la usano, o filtrabili per singolo cliente): impression, reach, click, CTR, CPC, CPM, hook3s%, hold50%, lead, CPL, appuntamenti, show (presentati), chiusure (accettati), incassato, spesa, ROAS.

**Classifica globale**, 4 viste ordinabili:
1. Per appuntamenti generati (volume)
2. Per costo per appuntamento (efficienza)
3. Per chiusure (volume vendite)
4. Per ROAS (ritorno)

**Health score** (0-100): blend di ROAS, show-rate (presentati/fissati), hook-retention (hook3s%). Colore/tono in base a soglie (verde/giallo/rosso).

**Diagnosi automatica testuale** per ogni creatività, con azione consigliata, es:
- Spesa senza lead → "spegnere o rivedere targeting/creatività"
- ROAS ≥ soglia alta → "winner, scalare budget gradualmente"
- CTR alto ma pochi lead → "hook forte, landing/messaggio debole, allineare"
- Molti lead ma pochi show → "lead poco qualificati, alzare l'asticella nella creatività"
- ROAS sotto break-even → "mettere in pausa, reinvestire sui winner"

**Scheda dettaglio creatività**: 3 tab — Funnel (funnel verticale completo impression→click→lead→appuntamenti→show→chiusure→incassato, con % conversione e costo per step), Trend & ritorno (andamento 14gg su ROAS/CPL/spesa giornaliera + metriche di ritorno), Lead attribuiti (elenco lead con stato).

## 10. Integrazione Meta Ads

- **Lead**: webhook Meta Lead Ads → insert automatico in `leads`, con attribuzione a `creativita_id` tramite campaign/ad ID.
- **Metriche**: sync periodico (cron, es. Vercel Cron o Supabase Edge Function schedulata) via Meta Insights API → popola `creativita_metriche` (spesa, impression, reach, click, CTR, CPC, CPM).
- **Gestione campagne v1**: sola lettura + toggle ON/OFF di campagne esistenti (start/pause via Meta Marketing API). Creazione/editing di nuove campagne dall'interno della piattaforma è **v2, fuori scope v1** (richiede molto più sviluppo: UI creazione ads, gestione creatività/budget/targeting via Marketing API write).
- **Config**: token Meta a livello di sistema (impostazioni owner/admin), ogni cliente collegato al proprio ad account Meta specifico (`act_...`), con prefisso campagne opzionale per account condivisi tra più clienti.

## 11. Integrazione Google Calendar

- OAuth per cliente in fase di onboarding (refresh token salvato su `clienti.google_calendar_refresh_token`).
- Quando un lead passa a stato "Fissato" con `data_appuntamento` valorizzata, il sistema crea un evento sul Google Calendar del cliente (titolo con nome lead, orario, durata da `durata_appuntamenti` del cliente, indirizzo lead se disponibile).
- Se il cliente non ha ancora collegato il calendario, l'evento non viene creato e il PM riceve un alert per sollecitare il collegamento.

## 12. Dashboard per ruolo

- **Owner/Admin**: dashboard agenzia — fatturato totale (somma retainer clienti attivi), classifica pod (per fatturato/performance), classifica setter (per conversione/velocità), churn rate agenzia, classifica creatività globale, drill-down su ogni pod/cliente, quadro contratti/rinnovi (vedi sezione 13).
- **PM**: dashboard pod — funnel aggregato dei clienti del pod, alert anomalie (es. % fissaggio sotto soglia, nessun lead da 48h), client health score per individuare clienti a rischio abbandono, lista clienti con drill-down, gestione rate pagamento e scadenze contrattuali.
- **Advertiser**: dashboard pod — spesa/ROAS/CPL per cliente, classifica creatività (propri clienti + globale), gestione toggle campagne Meta per i clienti assegnati.
- **Setter**: dashboard personale + pod — chiamate fatte, % risposta, % fissaggio (dati propri e aggregato pod), speed-to-lead medio (tempo lead→primo contatto), CRM lead dei clienti assegnati con filtro "da chiamare".
- **Cliente**: dashboard proprio funnel con filtro periodo (giorno/settimana/mese/range custom/tutto) + CRM propri lead in sola visualizzazione tranne i campi che gli competono (presentato, esito sopralluogo, importo).

Tutte le dashboard con filtro periodo.

## 13. Metriche business (agenzia)

- **Fatturato per pod/agenzia**: somma `retainer_mensile` dei clienti attivi, per pod e totale.
- **Churn rate**: % clienti disattivati nel periodo su clienti attivi a inizio periodo (per pod e totale).
- **Client health score**: score 0-100 per cliente, mix di %fissaggio, %presentazione, ROAS, trend spesa — per identificare clienti a rischio prima che disdicano.
- **SLA / speed-to-lead**: tempo medio tra `data_ingresso` lead e `data_contatto`, per setter e per pod — metrica critica di reattività.
- **Tempo medio pipeline**: giorni medi lead→chiamata, chiamata→fissato, fissato→sopralluogo — per individuare colli di bottiglia nel pod.
- **LTV cliente agenzia**: mesi medi di permanenza × retainer medio. Variante "LTV dopo 4 mesi" (LTV calcolato solo su clienti oltre i 4 mesi di permanenza, per depurare i dati dai clienti troppo recenti).
- **Tasso rinnovo**: % clienti che rinnovano il contratto a scadenza su totale contratti scaduti nel periodo.
- **Clienti in onboarding / attivi / attivi rinnovati / persi**: conteggi per stato contrattuale.
- **Scadenze (30gg)**: numero contratti in scadenza nei prossimi 30 giorni.
- **Scaduti ma attivi**: contratti scaduti ma cliente ancora operativo (rinnovo informale/in trattativa).
- **Time To Value**: giorni medi da `data_attivazione` cliente al primo appuntamento fissato. Calcolato su due finestre (30gg e 60gg) per vedere l'andamento nel tempo. *Assunzione da confermare con l'utente.*
- **Classifica pod**: ranking per fatturato/performance.
- **Classifica setter**: ranking per conversione/velocità (speed-to-lead, %fissaggio).

## 14. Fuori scope v1 / backlog v2

- Notifiche real-time nuovo lead (WhatsApp/Slack/in-app push)
- Creazione/editing campagne Meta dall'interno della piattaforma (v1 = sola gestione campagne esistenti)
