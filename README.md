# DeepSearch Personale — addon per AiOStreams / TorBox

## Cosa contiene

Addon per **stream e sottotitoli**, non altera Home, cataloghi o AIOMetadata. Accetta gli ID IMDb di film e serie TV, recupera metadati tramite Cinemeta, interroga gli indici abilitati sul Worker, filtra per titolo e anno/episodio, elimina duplicati tramite `infoHash` e restituisce stream torrent nel formato Stremio. AiOStreams esegue **Service Wrapping con TorBox** (per la sola ricerca di base non occorre la chiave TorBox).

- Italiano/inglese/altre lingue: interrogazione del titolo canonico e, se si inserisce `TMDB_API_KEY`, anche titoli alternativi (fra cui IT, EN e altri). Le lingue nel nome del file NON garantiscono che la traccia audio esista.
- Serie TV: solo risultati che indicano chiaramente l'episodio esatto (SxxEyy o NxEE). Le raccolte senza un indice verificabile per la singola puntata vengono scartate.
- Film: anno di uscita obbligatorio per limitare i falsi positivi, configurabile con `REQUIRE_YEAR`.
- Qualità: tag 4K/1080p/720p, bitrate/qualità e priorità più avanzate vanno impostate in AiOStreams.
- Niente scraper di siti arbitrari: solo API documentate; per altri indexer va realizzato un adattatore.

## Ricerca per file e per lingua dalla 1.13

Quando un indice restituisce la tabella dei file di una stagione, DeepSearch controlla anche le singole puntate. Usa solo indici espliciti del torrent, nomi completi e dimensioni del file. Il titolo della serie, la stagione e la puntata devono coincidere. I secondi del file prevalgono e non vengono copiati dalla cartella. Un ID del gestore, la posizione nella lista o il solo nome del pacchetto non bastano. La verifica del singolo file è disponibile nei percorsi Knaben, Bitsearch, TorBox Search e TSP se i dati sono presenti.

Per i titoli internazionali la seconda ricerca in alcuni indici usa forme senza punteggiatura con ITA o ITALIAN. Quando ci sono almeno sei ricerche Knaben di una serie senza un titolo italiano diverso, l’ultima può cercare la stagione italiana. Le prime cinque rimangono invariate. I pacchetti privi di dati sul singolo file non diventano fonti riproducibili. Restano invariati i limiti di richieste per servizio.

Con l’espansione italiana attiva, dopo le quote protette e le tracce confermate, i posti rimanenti possono andare alle altre indicazioni di audio IT e poi ai sottotitoli italiani completi. La sigla nel nome resta un indizio. Il numero di fonti mostrate dipende anche dai filtri del lettore e degli altri add-on.

## Recupero delle tracce italiane dalla 1.12

Il controllo degli indici avviene prima del confronto delle lingue. Se due file di uno stesso pacchetto rappresentano la puntata richiesta e hanno durate compatibili, la presenza di audio italiano misurato può far scegliere il file che lo contiene. Il limite complessivo dei risultati non cambia. Dopo le quote dedicate a italiano, inglese e copie multilingue, gli altri posti disponibili vengono usati prima per le tracce IT e EN rilevate. L’ordinamento finale viene applicato dal profilo AIOStreams.

Con l’espansione italiana attiva, il modulo `italian-titles.mjs` associa 105 ID al titolo italiano per il tipo di opera corretto, anche in assenza di TMDB. Per questi nomi rimangono obbligatori i controlli su anno del film o puntata. Le ricerche aggiuntive si distribuiscono tra le varianti convalidate. Quando il titolo della serie non cambia tra le lingue, TSP può usare la seconda ricerca per la variante con ITA. Nessuna nuova chiave, richiesta a pagamento o fonte aggiuntiva.

ITAENG, AudioITA e sigle simili sono solo indizi. Il riconoscimento delle tracce gestisce anche campi lingua con spazi, codici come it_IT e file MOV con codice italiano QuickTime. La classificazione conserva separati commenti, audiodescrizioni e sottotitoli. Le informazioni sulle tracce vengono aggiornate su richiesta in `tracks-v4` senza eliminare le chiavi precedenti.

Il controllo dell’episodio scarta ulteriori intervalli italiani e anni precedenti alla serie nascosti dopo indicazioni di lingua o qualità. L’assenza di una durata misurata riduce le possibilità di identificare un file etichettato male. Le fonti fornite da altri add-on restano indipendenti.

## Episodi, alternative e sottotitoli dalla 1.11

La selezione finale di un solo file per hash avviene dopo il controllo della durata e dei singoli indici di libreria. Una puntata di 47 minuti può così prevalere su un film di 152 minuti nella stessa raccolta. Quando si raggiunge il limite dei candidati, una copia con nome, dimensione in byte, durata e metadati delle tracce identici può cedere il posto a una variante della stessa lingua. Non cambiano i limiti impostati o la selezione finale del lettore, che può abbinare anche altri add-on.

Per la traduzione automatica il controllo del nome della puntata è esteso ai file interni agli ZIP. Le cronologie che ripartono da zero, i file in conflitto con l’episodio e gli archivi ambigui vengono scartati. Due interlocutori espliciti rimangono separati e le righe italiane vengono bilanciate. I tempi originali sono conservati, anche per battute sovrapposte.

Se la durata del video è stata letta direttamente, si confronta con la fine dell’ultima battuta. Per video di almeno cinque minuti è richiesta una copertura fino ad almeno metà durata. Il ritardo massimo ammesso oltre la durata è il maggiore fra due minuti e l’8 per cento. La regola evita abbinamenti chiaramente incompatibili e non certifica la sincronizzazione. Si applica alla selezione delle tracce inglesi da tradurre con durata nota e al collegamento della traduzione a ogni file, anche in cache. Il lettore può richiedere i sottotitoli per solo ID senza fornire la durata. Le tracce italiane elencate dal fornitore originale vengono controllate solo per nome e metadati.

La cache delle traduzioni passa a it-v2 su richiesta, mantenendo lo stesso limite giornaliero e senza cancellare i dati precedenti. Lo stato timing-mismatch indica che la traccia non corrisponde alla durata rilevata. I collegamenti già emessi restano validi fino alla loro scadenza.

## Identità del file e ruolo delle tracce dalla 1.10

Quando più fonti segnalano lo stesso torrent, il risultato con indice del file esplicito ha la precedenza sulla voce generica. La durata e le dimensioni si possono integrare soltanto tra segnalazioni dello stesso indice. Le fonti e il numero massimo di seed restano comuni. Così un titolo generico con etichetta 4K non può nascondere la durata incompatibile del file effettivo. Il limite resta un risultato per hash. Senza indice non è sempre possibile distinguere le varianti.

DeepSearch separa dai doppiaggi le tracce di commento e di audiodescrizione riconoscibili nei metadati MKV, MP4 e Community. Nella descrizione «AD IT» indica l’audiodescrizione italiana e «Commento IT» la traccia di commento. Se la lingua dell’audio principale è ignota, una lingua già individuata solo nei sottotitoli o in una traccia accessoria non guadagna un posto riservato in base al nome. La pulizia degli indizi nel nome trasmesso ad AIOStreams lascia invariato il file originale. Le etichette con punto interrogativo restano ipotesi e non c’è analisi del parlato.

Le verifiche vengono rinnovate a richiesta nello spazio tracks-v3. I messaggi precedenti conservano i candidati senza importare le vecchie classificazioni. Nessun servizio o segreto aggiuntivo. Eseguire i test con `node --test`.

## Audio verificato e file corretti dalla 1.9.1

Prima di limitare il numero di candidati, DeepSearch considera anche le tracce appena lette nella libreria. Così un file con audio italiano disponibile, ma privo di etichette nel nome, può rientrare tra le proposte anche dopo 160 risultati di qualità superiore in un'altra lingua. I soli sottotitoli italiani non valgono come doppiaggio. Il controllo riutilizza le verifiche avviate durante la ricerca e mantiene sia il limite delle letture dirette sia quello dei risultati in coda.

Un conflitto accertato nel file selezionato libera spazio per una proposta alternativa. In presenza di alternative si dà precedenza ai file con minutaggio compatibile o ancora sconosciuto. La durata dichiarata da un indice può essere corretta in seguito con quella misurata sul file. Il controllo finale continua a usare le soglie descritte sotto.

La verifica riconosce le indicazioni di stagione e puntata anche in italiano, per esempio «Stagione 1 Episodio 3». Controlla se il nome effettivo di un film in libreria inizia con un anno diverso tra parentesi. Evita di basarsi solo su questo dato per i restauri, le date multiple, i titoli numerici e i pacchetti ambigui. Le decisioni riguardano le fonti che passano da DeepSearch.

## Lingue e tempi di ricerca dalla 1.9

Il classificatore comune legge i tag dopo il titolo. «ENG SUB ITA» indica audio inglese, mentre «ITA ENG SUB ITA» indica due possibili lingue audio. Commenti, sottotitoli forzati e cartelli restano separati. Le lingue dedotte dal nome sono indizi. Nei risultati molto numerosi la selezione riserva posti alle tracce italiane e inglesi già note, a parità di identificativo e file, entro la scadenza dei dati. Conserva anche le edizioni italiane più leggere. L’ordine finale per profilo resta in AIOStreams.

Nel percorso di riproduzione il catalogo principale deve identificare il titolo corretto. Dopo il riscontro, la ricerca dei titoli tradotti e quella delle date di trasmissione possono procedere in parallelo. Le chiamate facoltative durante questa fase condividono al massimo 1,5 secondi, ridotti se il catalogo ha già usato parte dei 6,5 secondi complessivi. Se mancano le alternative si continua con il titolo italiano già risolto. La verifica della durata dell’episodio durante la ricerca resta indipendente. Nessun nuovo fornitore o abbonamento richiesto.

## Durata del file e controllo delle versioni dalla 1.8

DeepSearch confronta i minuti del film o del singolo episodio con la durata disponibile per il file. Ricava il riferimento dal catalogo Cinemeta e, quando già richiesti e coerenti con stagione ed episodio, dai metadati di TVmaze o TMDB. Per le copie già pronte in libreria usa le stesse letture parziali delle tracce MKV, WebM, MP4 e M4V. Utilizza anche la durata del file corrispondente nei dati AIOStreams Community e i campi esplicitamente in secondi degli indici compatibili. La durata del catalogo non viene mai presentata come durata del file.

- Per un film di 100 minuti accetta normalmente da 80 a 135 minuti. Un’edizione estesa identificabile può arrivare a 185 minuti. Si tratta di soglie euristiche, pensate per tollerare tagli, differenze di velocità e titoli di coda.
- Per un episodio di durata nota accetta dal 65% al 155% del riferimento. Se è disponibile solo la media della serie, esclude i file più brevi di un quarto della media, con soglia massima di 6 minuti e solo per medie di almeno 15 minuti. Solo per S01E01 e medie di almeno 20 minuti esclude anche file oltre il maggiore tra 100 minuti e il 215% della media. La media non si applica alla stagione zero.
- Per i riferimenti esatti di almeno 5 minuti ammette comunque almeno 2 minuti in meno o 3 in più. Sotto i 5 minuti, con durata assente o ambigua, conserva il risultato se supera gli altri controlli.
- Il nome viene controllato anche per teaser, clip, contenuti extra e dietro le quinte, rispettando le parole che fanno parte del titolo. Per i film verifica l’anno e gli eventuali identificativi IMDb espliciti. Per le serie controlla anche l’anno indicato prima del codice dell’episodio, ammettendo l’anno di uscita della serie e quello della puntata se noto.

Dalla versione 1.8.1, con `ENABLE_TVMAZE=true`, se il catalogo riporta la data ma manca la durata del singolo episodio, la ricerca consulta anche [TVmaze](https://www.tvmaze.com/api#episode-by-number) in parallelo agli indici. Verifica ID IMDb, anno della serie se disponibile, stagione, puntata e data di trasmissione con tolleranza di un giorno. La richiesta si ferma entro 1,8 secondi e rispetta la scadenza complessiva della ricerca. Le risposte confermate restano in memoria fino a 24 ore. Se la verifica fallisce, rimane il riferimento del catalogo. Il controllo della libreria confronta anche il nome del file selezionato e la cartella con la serie richiesta, così da scartare film con lo stesso titolo e anno precedente o puntate diverse senza doverne leggere la durata.

Il controllo avviene anche quando la coda aggiorna una ricerca già in cache. Il formato di archivio delle verifiche passa a `tracks-v2` per rileggere progressivamente i dati mancanti. Il Worker include i secondi disponibili in [`behaviorHints.duration`](https://aiostreams.org/reference/addon-protocol/streams/). Il dato è facoltativo. Un file può ancora comparire alla prima ricerca, prima delle verifiche in coda, o se arriva da un altro add-on. La durata non certifica l’identità del contenuto.

## Ricerca italiana estesa dalla versione 1.7

Con `ENABLE_ITALIAN_EXPANSION = "true"`, DeepSearch affianca alle query esistenti fino a cinque ricerche mirate sugli indici già attivi. Per i film usa il titolo italiano e l’anno. Per le serie distribuisce tra gli indici le forme S02E01 e 2x01. Se il titolo localizzato coincide con quello originale cerca anche un titolo alternativo italiano restituito dai metadati. In mancanza di una variante distinta, cerca con il termine ITA. Una parola nella query non dimostra che esista una traccia audio italiana.

Restano operativi i controlli su anno, episodio, lingua e duplicati. `MAX_PROVIDER_REQUESTS` limita le ricerche pianificate. Alcune ricerche possono richiedere più chiamate HTTP. Per lasciare spazio alle verifiche, il numero di query aggiuntive si riduce quando sono attivi altri servizi. I mirror di 1337x condividono tre richieste di dettaglio. Le risposte dipendono dalla disponibilità degli indici. Le fonti private richiedono un accesso autorizzato.

Per disattivare le query aggiuntive, imposta `ENABLE_ITALIAN_EXPANSION = "false"` e ridistribuisci il Worker. Le due modalità usano cache distinte. I test si eseguono con `node --test` e risposte simulate.

## Sottotitoli automatici EN → IT dalla versione 1.5

Con `ENABLE_AUTO_SUBS`, Workers AI e la coda dedicata `CAPTION_JOBS`, DeepSearch può aggiungere una traccia italiana in formato SRT. Se OpenSubtitles v3 offre già un risultato italiano completo, lo lascia al fornitore originale. In caso contrario confronta fino a due tracce inglesi per lo stesso titolo e lo stesso episodio. Le indicazioni di traccia forzata vengono escluse.

La verifica parte durante la ricerca se è disponibile un file TorBox già controllato, con lingua conosciuta e senza alternative italiane verificate. Può partire anche su richiesta del lettore tramite la risorsa `subtitles`. Llama 3.3 con schema di risposta vincolato su Cloudflare riceve solo il testo suddiviso in piccoli gruppi numerati. Se manca una battuta, il secondo modello M2M100 la traduce singolarmente e il Worker la reinserisce nel suo intervallo. Il Worker conserva gli intervalli temporali originali, controlla il numero delle battute e verifica in modo indicativo la lingua. La qualità della traduzione e la sincronizzazione con montaggi diversi possono variare. Se la traccia è pronta viene esposta tramite la risorsa `subtitles` e allegata ai risultati idonei come `Sub IT IA`. La lingua audio e i sottotitoli incorporati restano distinti.

I testi temporanei per la traduzione sono conservati nel KV privato fino a un’ora. Il risultato è disponibile per 14 giorni con un indirizzo casuale separato dalla chiave dell’addon. Il file scade entro un giorno ulteriore. Chi possiede il link può leggere quella singola traccia. Non pubblicare link di accesso, sottotitoli o credenziali. Il servizio non scarica il video. La protezione locale del consumo prevede quattro unità al giorno sull’istanza, ciascuna fino a 18 gruppi. Vale anche la quota del piano [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/). Per interrompere la funzione disattivare `ENABLE_AUTO_SUBS`.

La prima richiesta può restituire un elenco vuoto durante la preparazione. Aggiornare le fonti e riaprire i sottotitoli dopo qualche minuto. Per assistenza la rotta privata `/caption-status/{type}/{id}.json` riporta lo stato senza contenuti, link o credenziali. In AIOStreams lasciare che la voce Custom erediti le risorse dal manifest o abilitare Streams e Subtitles. Gli altri fornitori di sottotitoli rimangono attivi.

## Lettura delle tracce dalla libreria TorBox

Con `ENABLE_TRACK_PROBE = "true"` il Worker verifica le lingue dei file già pronti nella libreria TorBox collegata. Usa un segreto Cloudflare chiamato `TORBOX_TRACKS_API_KEY` o, se assente, `TORBOX_SEARCH_API_KEY`. Senza credenziali la ricerca continua a funzionare. Non salvare chiavi in Git, nei file di configurazione o negli screenshot.

Il controllo riguarda solo le copie trovate dalla ricerca, con un file video che corrisponde al titolo e all’episodio o anno. Il Worker usa `mylist` e `requestdl` per richiedere link temporanei al servizio. Non aggiunge torrent, non avvia la riproduzione e non restituisce questi link al client. Il traffico di lettura può essere conteggiato dal servizio.

La prima lettura è di 64 KiB. Per MKV e WebM arriva fino a 256 KiB totali se necessario. Per MP4 e M4V può leggere il blocco moov oppure richiedere fino a quattro intervalli mirati anche se l’indice è molto grande. Se il server ignora la richiesta parziale, il file è ambiguo o le tracce non sono leggibili, restano le indicazioni originali. Una lingua non dichiarata rimane `und`. I codici delle lingue provengono dai metadati e possono contenere errori. Il controllo non ascolta il parlato e non certifica la completezza o la sincronizzazione dei sottotitoli.

### Verifica progressiva dalla versione 1.4

- Le prime verifiche dirette partono insieme alla ricerca. `TRACK_FOREGROUND_CHECKS` è configurabile da 1 a 4, con valore iniziale 2. La coda Cloudflare `TRACK_JOBS` prosegue in gruppi di cinque per le altre copie idonee tra i 160 risultati massimi dalla versione 1.4.1, scorrendo anche le pagine successive della libreria. La disponibilità degli indici e le quote del servizio restano determinanti.
- Le richieste ai servizi che rispondono con 429 o 503 rispettano una pausa locale basata su `Retry-After`. Le ricerche per ID e titolo principali precedono i fornitori HTML più lenti. Per i titoli con & la ricerca include anche le varianti con “and” e “und”.
- Con `ENABLE_COMMUNITY_TRACKS` attivo il Worker confronta localmente gli identificativi delle sole copie provenienti da indici pubblici con il filtro di [AIOStreams Community](https://community.aiostreams.org/api). Invia al servizio solo gli hash pubblici potenzialmente presenti. Il servizio non riceve la libreria, le credenziali, i nomi dei file o i video. I pacchetti compatibili vengono decodificati in locale. Episodi discordanti, risultati ambigui e tracce esterne vengono ignorati.
- `behaviorHints.deepSearchTrackSource` distingue `file` e `community`. La lettura diretta ha precedenza. La risposta di ricerca può essere riutilizzata per 5 minuti e viene aggiornata con le nuove verifiche quando il client richiede di nuovo i risultati. La propagazione del KV e la cache del client possono richiedere altro tempo.
- Il KV privato `TRACK_CACHE` conserva identificativi delle copie, codici lingua, durata in secondi se nota e stato tecnico sotto una chiave derivata dal titolo e dall’episodio. I dati diretti sono utilizzabili fino a 30 giorni e quelli condivisi fino a 6 ore. I messaggi temporanei contengono l’identificativo IMDb, indici, hash e risultati parziali. Nessun link temporaneo o token viene copiato in coda o in KV. `X-DeepSearch-Background` indica lo stato della coda e della consultazione condivisa, `X-DeepSearch-Community` conta le copie arricchite da quest’ultima.
- Il deploy richiede autorizzazioni per creare o collegare KV e Queues. Durante lo sviluppo usare binding di prova. La ricerca di base continua senza i binding. Impostare `ENABLE_COMMUNITY_TRACKS` a `false` per fermare le nuove richieste alla community, oppure `ENABLE_TRACK_PROBE` a `false` per disattivare l’intera verifica.

Quando la verifica riesce, `behaviorHints.deepSearchTracks` contiene quattro elenchi di codici, `audio`, `subtitles`, `forced` e `commentary`. Solo l’audio principale genera le bandiere in descrizione. I sottotitoli italiani e inglesi senza indicazione di traduzione parziale aggiungono rispettivamente `Sub IT` e `Sub EN` alla fonte. Nel filtro SEL di AIOStreams Custom è possibile includere `keyword(streams, 'indexer', 'Sub IT')` insieme a `subtitles(streams, 'Italian')`. L’intestazione HTTP `X-DeepSearch-Tracks` segnala lo stato sintetico del controllo.

## Installazione gratuita con Cloudflare Workers

1. Usa [Cloudflare Workers & Pages](https://dash.cloudflare.com/) sul piano **Free** (non selezionare Workers Paid).
2. **Via browser, senza PC acceso né terminale:** crea un repository **privato** su GitHub; carica i file estratti dallo ZIP mantenendo i moduli `.mjs` accanto a `wrangler.toml`. Da Cloudflare: **Workers & Pages → Create application → GitHub**, collega il repository e avvia il deployment. La [documentazione di Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) conferma il deployment automatico da GitHub.
3. In Cloudflare, nella pagina del Worker, apri **Settings → Variables and Secrets** e aggiungi `DEEPSEARCH_TOKEN` come **Secret**: usa un valore casuale di almeno 24 caratteri. Se necessario, avvia un nuovo deployment. Non inserirlo mai in codice pubblico.
4. Prendi il sottodominio `workers.dev` effettivamente assegnato da Cloudflare. Il tuo manifest avrà forma `https://NOME.UTENTE.workers.dev/{TOKEN}/manifest.json`; sostituisci i segnaposto, senza condividere l'URL completo.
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

## Versione 1.6.0

- L’adattatore Cauldron IT aggiunge una richiesta di metadati per ID IMDb al piano esistente, entro il limite configurato. Si disattiva con `ENABLE_CAULDRON_IT=false`. Filtra anno o episodio e lingua dichiarata, poi applica i controlli comuni. Una dicitura nel nome del file non certifica la traccia audio. Usare solo contenuti autorizzati.
- L’add-on separato per Nuvio si installa da `/discovery/<invito>/manifest.json`. Il manifest storico di DeepSearch resta limitato a stream e sottotitoli. Le impronte in `invitations.mjs` sono verificatori SHA-256 di inviti casuali da 32 byte in base64url, privi di padding. Si possono sostituire tramite `DISCOVERY_INVITES` in formato JSON. Per una nuova installazione generare inviti propri e sostituire tutti i verificatori. Non pubblicare mai i valori di partenza.
- Un invito di tipo `search` offre esclusivamente la ricerca. Fino a sei suggerimenti, con controlli su tipo, ID e crediti. I titoli semplici restano ai cataloghi già installati. In mancanza di riscontri, una richiesta descrittiva può passare a Workers AI. La cache dei risultati positivi dura sei ore. Il limite di otto tentativi AI al giorno è indicativo per via della consistenza eventuale di KV.
- Gli inviti di tipo `profile` sono facoltativi e vanno usati una sola volta per profilo, con il consenso mostrato da Nuvio. Evitare su liste condivise o se è attivo un altro sistema di consigli. Conservano in KV l’ID del titolo, il tipo e l’ora per 90 giorni unicamente al termine di almeno l’85% del video o con “visto”. “Non visto” rimuove il titolo. I metadati provengono da Cinemeta. I consigli considerano fino a quattro titoli recenti. Aprire `/discovery/<invito>/manage` per azzerare le preferenze, rimuovere l’add-on per interrompere gli eventi.
- `/discovery/demo` esegue tre ricerche fisse su dati pubblici e prova i consigli con una visione sintetica, senza consultare profili, chiavi o IA.
