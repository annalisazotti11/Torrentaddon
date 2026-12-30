# DeepSearch Personale — addon per AiOStreams / TorBox

## Cosa contiene

Addon **stream-only**, non altera Home, cataloghi o AIOMetadata. Accetta gli ID IMDb di film e serie TV, recupera metadati tramite Cinemeta, interroga gli indici abilitati sul Worker, filtra per titolo e anno/episodio, elimina duplicati tramite `infoHash` e restituisce stream torrent nel formato Stremio. AiOStreams esegue **Service Wrapping con TorBox** (per la sola ricerca di base non occorre la chiave TorBox).

- Italiano/inglese/altre lingue: interrogazione del titolo canonico e, se si inserisce `TMDB_API_KEY`, anche titoli alternativi (fra cui IT, EN e altri). Le lingue nel nome del file NON garantiscono che la traccia audio esista.
- Serie TV: solo risultati che indicano chiaramente l'episodio esatto (SxxEyy o NxEE). I season pack vengono scartati per evitare di selezionare il file errato.
- Film: anno di uscita obbligatorio per limitare i falsi positivi, configurabile con `REQUIRE_YEAR`.
- Qualità: tag 4K/1080p/720p, bitrate/qualità e priorità più avanzate vanno impostate in AiOStreams.
- Niente scraper di siti arbitrari: solo API documentate; per altri indexer va realizzato un adattatore.

## Lettura delle tracce dalla libreria TorBox

Con `ENABLE_TRACK_PROBE = "true"` il Worker verifica le lingue dei file già pronti nella libreria TorBox collegata. Usa un segreto Cloudflare chiamato `TORBOX_TRACKS_API_KEY` o, se assente, `TORBOX_SEARCH_API_KEY`. Senza credenziali la ricerca continua a funzionare. Non salvare chiavi in Git, nei file di configurazione o negli screenshot.

Il controllo avviene solo per gli hash trovati dalla ricerca, con un file video che corrisponde al titolo e all’episodio o anno. Esamina fino a 1000 elementi della libreria e legge fino a due nuovi file a ogni ricerca senza cache. Il limite `TRACK_PROBE_LIMIT` è configurabile da 1 a 4. Il Worker usa `mylist` e `requestdl` per richiedere link temporanei al servizio. Non aggiunge torrent, non avvia la riproduzione e non restituisce questi link al client. Il traffico di lettura può essere conteggiato dal servizio.

La prima lettura è di 64 KiB. Per MKV e WebM arriva fino a 256 KiB totali se necessario. Per MP4 e M4V può leggere anche il blocco moov fino a 1 MiB. Se il server ignora la richiesta parziale, il file è ambiguo o le tracce non sono leggibili, restano le indicazioni originali. Una lingua non dichiarata rimane `und`. I codici delle lingue provengono dai metadati e possono contenere errori. Il controllo non ascolta il parlato e non certifica la completezza o la sincronizzazione dei sottotitoli.

Quando la verifica riesce, `behaviorHints.deepSearchTracks` contiene quattro elenchi di codici, `audio`, `subtitles`, `forced` e `commentary`. Solo l’audio principale genera le bandiere in descrizione. I sottotitoli italiani e inglesi senza indicazione di traduzione parziale aggiungono rispettivamente `Sub IT` e `Sub EN` alla fonte. Nel filtro SEL di AIOStreams Custom è possibile includere `keyword(streams, 'indexer', 'Sub IT')` insieme a `subtitles(streams, 'Italian')`. L’intestazione HTTP `X-DeepSearch-Tracks` segnala lo stato sintetico del controllo.

## Installazione gratuita con Cloudflare Workers

1. Usa [Cloudflare Workers & Pages](https://dash.cloudflare.com/) sul piano **Free** (non selezionare Workers Paid).
2. **Via browser, senza PC acceso né terminale:** crea un repository **privato** su GitHub; carica i file estratti dallo ZIP mantenendo i moduli `.mjs` accanto a `wrangler.toml`. Da Cloudflare: **Workers & Pages → Create application → GitHub**, collega il repository e avvia il deployment. La [documentazione di Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) conferma il deployment automatico da GitHub.
3. In Cloudflare, nella pagina del Worker, apri **Settings → Variables and Secrets** e aggiungi `DEEPSEARCH_TOKEN` come **Secret**: usa un valore casuale di almeno 24 caratteri. Se necessario, avvia un nuovo deployment. Non inserirlo mai in codice pubblico.
4. Prendi il sottodominio `workers.dev` effettivamente assegnato da Cloudflare. Il tuo manifest avrà forma `https://NOME.UTENTE.workers.dev/VALORE_DI_ADDON_TOKEN/manifest.json`; sostituisci i segnaposto, senza condividere l'URL completo.
5. In AiOStreams v2: **Addons → Installed → Add by URL**, incolla il manifest. Abilita **Service Wrapping** per questo addon e TorBox fra i servizi. Il Worker restituisce torrent `infoHash` e AiOStreams li converte nei collegamenti TorBox.
6. Configura **Groups** in AiOStreams per usare DeepSearch come fallback quando le fonti principali restituiscono pochi stream validi. Salva, poi prova su Nuvio/Stremio. **Non toccare i cataloghi AIOMetadata.**

Alternativa tramite terminale, solo per il primo deployment: nella cartella estratta esegui `npm run deploy`, poi `npx wrangler secret put ADDON_TOKEN`. Il server resterà su Cloudflare; non è necessario lasciare acceso il computer.

**Opzionale:** Per più titoli tradotti, inserisci `TMDB_API_KEY` come segreto (`npx wrangler secret put TMDB_API_KEY`). Per il limite API Bitsearch più alto, aggiungi `BITSEARCH_API_KEY` (facoltativo). Non inserire la chiave TorBox nell'addon.

## Test (senza rete)

`npm test`

## Verifiche ancora necessarie dopo il deployment

- Test reali contro entrambe le API: in questo ambiente sono state verificate le rispettive documentazioni ma non è stato possibile inviare richieste HTTP live, quindi lo schema Knaben può richiedere un piccolo adeguamento.
- Test operativo AiOStreams/TorBox su un film liberamente distribuibile e un episodio con diritto di riproduzione.
- Verifica delle quote giornaliere delle API; Bitsearch dichiara 200 richieste/giorno senza API key, 1000/giorno con account gratuito. Cloudflare Workers Free riporta 100.000 richieste/giorno ma limiti CPU/subrequest separati.

## Limiti e sicurezza

L’addon interroga un insieme di indici configurabili. Non può garantire copertura completa, audio reale, riproducibilità di torrent senza file indicizzato, presenza di cache TorBox o gratuità futura delle piattaforme. Le opere e gli indexer sono soggetti a licenze, termini e leggi applicabili; utilizza solo materiali per i quali hai titolo di accesso.

Fonti tecniche: https://aiostreams.org/reference/addon-protocol/streams/ ; https://aiostreams.org/configuration/options/ ; https://aiostreams.org/faq/ ; https://knaben.org/api/v2/ ; https://bitsearch.eu/api ; https://developers.cloudflare.com/workers/platform/limits/
