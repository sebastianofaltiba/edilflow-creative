# Checklist Inserimento Cliente EdilFlow

## 1. Raccolta dati da Asana
- [ ] Nome cliente (da Asana, NON da ad account)
- [ ] Referente (Nome titolare)
- [ ] Project Manager
- [ ] Setter
- [ ] Obiettivo appuntamenti
- [ ] Orari appuntamenti
- [ ] Durata appuntamenti (default: "1 ora")
- [ ] Distanza appuntamenti (default: "1 ora")
- [ ] USP (se assenti su Asana → derivare dai nomi body degli ad)
- [ ] Indirizzo + raggio km
- [ ] Budget giornaliero
- [ ] ID ad account

## 2. Creazione client
- [ ] POST /api/clienti
- [ ] Verificare in DB che TUTTI i campi siano salvati (il POST ignora metaAdAccountId, metaAdAccountName, uspLabels)
- [ ] Impostare metaAdAccountId via SQL
- [ ] Collegare USP via _ClientUSPs join table
- [ ] Se account condiviso → impostare metaCampaignPrefix

## 3. Nomenclatura Facebook
- [ ] Campagne: `Edilflow [YYYY/MM/DD] DCT | Lead | CBO | {body name}` (o con `| PREFIX |` se account condiviso)
- [ ] Adset: `Form | Broad | age | Ita | indirizzo | Xkm` (pipe PRIMA di km!)
- [ ] Ad: `{hook name} - {body name}` oppure `no hook - {body name}`
- [ ] Body name: numero PRIMA poi nome, lowercase (es. "2 mista")

## 4. Video body in libreria
### PRIMA di importare, per OGNI body:
- [ ] Cercare se il body esiste GIÀ in libreria (per nome)
- [ ] Se esiste → collegare direttamente via SQL (UPDATE MetaCampaignLink SET videoId = ...)
- [ ] Se NON esiste → importare SOLO il video "no hook" (= body puro senza hook)
- [ ] MAI importare video che hanno un hook nel nome (cavallo, vetro rotto, no muffa, ecc.)
- [ ] "no hook" nel nome dell'ad = video body puro, NON un hook
- [ ] Rinominare il video importato con il nome body corretto (es. "4 sconti")
- [ ] Verificare dopo l'import che NON ci siano duplicati in libreria

### Hook
- [ ] Gli hook sono nel modello Hook, NON nel modello Video
- [ ] NON importare video con hook come Video separati
- [ ] NON duplicare hook già esistenti

## 5. Verifica finale
- [ ] Tutte le campagne sono "linked" in MetaCampaignLink
- [ ] Nessun video duplicato in libreria
- [ ] Nomi campagne nel DB aggiornati (ri-sincronizzare dopo rename su Facebook)
- [ ] Nome video corretto (con apostrofi, lowercase, numero prima)

## 6. GitHub
- [ ] Commit e push delle modifiche al codice (se presenti)

---

## Mapping USP da body names
- "gruppo d'acquisto" → Gruppo d'acquisto
- "agos" → Agos
- "posa" → Posa certificata
- "sconti"/"sconto" → Sconti
- "allarmi" → Allarmi
- "produzione" → Rivendita/Produzione
- "vetrate" → Vetrate
- "pergole" → Pergole

## Regola video name
- FIDARSI del nome video caricato su Facebook, NON del nome campagna o ad
- Numero PRIMA, poi nome, tutto lowercase
- Apostrofi preservati (es. "gruppo d'acquisto", NON "gruppo d acquisto")
