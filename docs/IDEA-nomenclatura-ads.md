# Idea: Nomenclatura strutturata per mapping video-ad

## Problema attuale
Il backend cerca il videoId dentro i campi creativi di Facebook (creative.video_id, object_story_spec.video_data.video_id, asset_feed_spec.videos[]). Ogni formato di ad (standard, DCT, Advantage+) mette il videoId in un posto diverso. Fragile e instabile.

## Soluzione ponte: nomenclatura
Rinominare le ads su Facebook con formato strutturato:

```
{nome video libreria} - hook {N}
```

Esempi:
- `conto termico - hook 1`
- `conto termico - hook 2`
- `sconti 4 - senza hook`

Il backend splitta il nome dell'ad per ` - `, prende la prima parte e fa match esatto con il nome del video in libreria. Se non matcha, fallback su "Associa a video" manuale.

## Perche funziona con il futuro
In futuro il tool creera le ads direttamente (selezionando body, 3 hook, 1-2 copy). Il tool generera automaticamente il nome con lo stesso formato. La logica di mapping non cambia.

## Piano operativo (da fare qui in chat, non nel tool)
1. Prendere tutte le ads da Facebook con i video associati (titolo file, thumbnail)
2. Prendere i video dalla libreria EdilFlow (dal DB)
3. Preparare tabella di matching: ad -> titolo file FB -> video libreria proposto
4. Sebastiano conferma o corregge
5. Rinominare le ads su Facebook via API/MCP
6. Solo dopo: implementare il matching per nome nel backend

## Note
- Il copy NON serve nel nome dell'ad
- Match per nome esatto, non fuzzy
- Fallback manuale gia esistente ("Associa a video")
- Librerie multiple in futuro (hook, body, copy separate)
