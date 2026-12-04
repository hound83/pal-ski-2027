# PAL Ski 2027 — overdracht naar Work

Bijgewerkt: 4 december 2026. Dit bestand hoort bij de actuele code in `main`.

## Start hier

- Project: **PAL Ski 2027 – Snow Tracker**.
- Eigenaar/opdrachtgever: Michael; GitHub-account `hound83`.
- Repository: https://github.com/hound83/pal-ski-2027
- Live app: https://pal-ski-2027.hound83.workers.dev/
- Gebruikers: Michael en collega's, voor hun wintersportreis van 31 maart t/m 5 april 2027.
- Doel: snel zien hoeveel sneeuw er ligt, hoe dat zich verhoudt tot eerdere seizoenen, wat de verwachting is en hoeveel pistes/liften open zijn.
- Open de actuele `main` vanuit GitHub; neem een oud ZIP-bestand of een eerdere chat-preview niet als basis.
- Lees eventuele `AGENTS.md`-instructies in de nieuwe werkomgeving en daarna deze overdracht, `README.md` en de relevante broncode.

## Wat is uitgevoerd

- Een werkende Nederlandstalige Cloudflare-webapp met vier dorpen: **Val Thorens, Les Menuires, Méribel en Courchevel**, in deze volgorde.
- De zichtbare dorpsnaam is **Méribel**, zonder `Centre`.
- Het hele dorpsblok opent/sluit de extra informatie. Links blijven zelfstandig klikbaar. Alle blokken starten dicht.
- Sneeuwhoogte dal en top, met hoogte boven zeeniveau en waar bekend de bergnaam.
- Snelle weergave `open / totaal pistes`; bij openklappen ook liften, dalafdaling, laatste sneeuwval, bron/datum en webcams.
- Afzonderlijke weergave voor laatste 24 uur en komende zeven dagen.
- Historische labels: **Gemiddeld rond vandaag** en **Gemiddeld rond [gekozen datum]**.
- Korte uitleg: `Gemiddelde sneeuwhoogte uit eerdere seizoenen.`
- Projectiedatum standaard 31 maart 2027; verstelbaar met datumkiezer.
- Geen vraagteken voor een onbekende trend. Alleen een trend als gisteren en vandaag dezelfde bron/meetplek betreffen.
- Centrale opslag van geldige waarnemingen, plus browseropslag als extra vangnet.
- Officiële Méribel-reserve uit Mottaret/Saulire; actuele gebiedswaarden mogen als praktische indicatie worden gebruikt.
- **Météo-France als extra automatische bron voor dalmetingen van alle vier dorpen.**
- Cloudflare Web Analytics blijft aanwezig; behoud de bestaande ski-beacon en vervang die niet door een token van padel/pizza.

## Belangrijke gebruikersvoorkeuren

- Dit is een praktisch overzicht voor collega's. Houd tekst duidelijk en compact, zonder uitgebreide wetenschappelijke of juridische voorbehouden.
- Gebruik een bruikbare gebiedsmeting als een exact dorpmeetpunt ontbreekt. Vooral bij Méribel heeft Michael dit expliciet gevraagd.
- Toon de werkelijke meetplek/hoogte kort in de uitklapdetails. Als een generieke Méribel-bron geen hoogte bevat, mag een benaderde hoogte met `ca.` worden getoond.
- Voeg Mottaret, Orelle, La Tania of Saint-Martin niet als extra dorpskaarten toe. Ze kunnen wel onderdeel zijn van een bron of het operationele skigebied.
- Verwar ontbrekende data niet met nul. Geldig gerapporteerde nulmetingen blijven wel bruikbaar.
- Geen fictieve actuele sneeuwmetingen gebruiken om gaten te vullen. Bewaar de laatste geldige waarde met de oorspronkelijke datum.
- Werk grotere samenhangende stappen af, test doelgericht en publiceer geautoriseerde wijzigingen. Vraag niet na elk klein onderdeel opnieuw toestemming.
- **Uitzondering die Michael expliciet heeft gevraagd: de nieuwe styling eerst voorstellen, pas na zijn akkoord toepassen.**

## Nog open: voorstel voor herkenbare Val Thorens-styling

Michael wil een minder algemeen gestileerd uiterlijk en meer herkenbare Val Thorens-elementen. Hij vroeg uitdrukkelijk: **eerst een voorstel**.

De nieuwe styling is nog niet uitgevoerd. Dit is de voorgestelde richting:

1. Een brede echte winterfoto van het dorp en de omringende bergkom in een compacte kop, ongeveer 170 px hoog. Titel `PAL Ski 2027`, subtitel `Val Thorens · 2.300 m`.
2. Sneeuwwit, grafiet en helder bergblauw, met een klein rood accent bij de titel. De bestaande kleuren van sneeuwbalken en historische/projectiemarkeringen behouden hun betekenis.
3. Stevige, iets smallere titels geïnspireerd op pisteborden; rustige overige tekst en strak uitgelijnde cijfers.
4. Strakkere dorpsblokken met minder kleurverlopen en schaduw, kleinere hoekafrondingen en duidelijke scheidingslijnen. Val Thorens subtiel uitlichten.
5. Een klein lokaal detail rond Cime Caron of de kabelbaan, met compacte links naar gebiedskaart en webcams. Geen grote foto bij ieder dorp.

Visuele referenties:

- https://www.valthorens.com/fonds-decran-val-thorens/
- https://www.les3vallees.com/en/experiences/cime-caron-destination
- https://www.les3vallees.com/en/live/webcams/val-thorens

Gebruik bij uitvoering een passende eigen of herbruikbare foto. Deze pagina's zijn beeldreferenties; de app hoeft geen officiële Val Thorens-site na te bootsen. De bestaande HTML/CSS en één geoptimaliseerde foto volstaan; er is geen nieuw framework nodig.

Volgende stap: ontwerpvoorstel laten beoordelen, daarna de goedgekeurde styling implementeren en live controleren. Als Michael in zijn nieuwe Work-opdracht al uitdrukkelijk akkoord geeft op deze richting, geldt dat als toestemming en hoeft dat niet opnieuw gevraagd te worden.

## Architectuur en belangrijkste bestanden

| Bestand | Verantwoordelijkheid |
| --- | --- |
| `public/index.html` | Compacte frontend, stijlen, grafiekbalken, historische ankers/projectie, uitklapdetails en browseropslag. |
| `src/sources.js` | Officiële sneeuwrapporten, Lumiplan-pistes/liften en Méribel-sneeuwreserve, Open-Meteo-weekverwachting. |
| `src/meteo-france.js` | Download/decompressie/CSV-parser voor het openbare Météo-France-archief. |
| `src/observations.js` | Geldigheid, herkomst, selectie, dagelijkse historie en behoud van laatste geldige waarneming. |
| `src/worker.js` | `GET /api/report`, gelijktijdige bronverzameling, caches, geplande updates en Durable Object. |
| `data/initial-observations.json` | Werkelijk gecontroleerde bronopgaven van 4 december 2026 als eenmalige startreserve. Geen demo of voorspelling. |
| `test/` | Bronfixtures, selectie/opslag, frontend en Workerd/Miniflare-integratietests. |
| `wrangler.toml` | Worker, assets, Durable Object-binding/migratie en cron. |

Geen framework/buildstap voor de frontend. De Worker gebruikt ES modules. Node.js 22+ en de bestaande npm-dependencies volstaan.

## Bronnen en selectie

De app kiest per dal-/topwaarde. De recentere geldige rapport-/meetdatum gaat voor; bij gelijke datum geldt:

1. Exacte officiële Les 3 Vallées-opgave (`priority: 0`).
2. Officiële Méribel-gebiedsreserve via Lumiplan (`0.5`).
3. Météo-France-waarneming (`0.75`).
4. Eerder bewaarde Sneeuwhoogte.nl-opgave (`1`).

Binnen gelijke bronprioriteit wordt waar beschikbaar de rapport-/meettijd vergeleken. Ophalen op een later tijdstip maakt de oorspronkelijke waarneming niet nieuwer. Meetwaarden van verschillende locaties worden niet gemiddeld.

### Officiële bronnen

- Sneeuw: `https://www.les3vallees.com/en/live/weather/{slug}`.
- Pistes/liften: `https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station={slug}`.
- Slugs: `val-thorens`, `les-menuires`, `meribel`, `courchevel`.
- Tel alleen individuele pistes/liften met de expliciete open-status. De kop van een bulletin kan ook geplande openingen bevatten.
- Operationele dekking: Val Thorens + Orelle; Les Menuires + Saint-Martin; Méribel Alpina + Mottaret; Courchevel + La Tania.

### Méribel-reserve

De oorspronkelijke Centre-/Mont Vallon-opgave kan lege `0/0`-placeholders geven. De al opgehaalde Méribel-Lumiplan-pagina bevat ook:

- Mottaret Centre op 1800 m als dalindicatie.
- Saulire op 2700 m als topindicatie.

Bij de controle op 4 december waren dit 49/145 cm. Deze getallen zijn geen defaults: de parser leest de live bron. Geldige primaire gegevens gaan bij gelijke rapportdatum voor; een recentere gebiedsopgave kan een oudere primaire vervangen.

De tijd in `intro_maj` is een bulletinupdate, geen bewezen tijdstip van elke sneeuwmeting. Sneeuwvelden gebruiken daarom `dateKind: 'bulletin'` en geen verzonnen exacte meettijd. Laatste sneeuwval wordt apart gelezen. De hoeveelheid van het laatste sneeuwevenement is geen 24-uurtotaal.

### Météo-France

- Dataset/bronvermelding: https://www.data.gouv.fr/datasets/archive-reseau-nivo-meteorologique
- Jaarbestand: `https://meteofrance.s3.sbg.io.cloud.ovh.net/data/OBS/NIVOSE/nivo_{YEAR}.csv.gz`
- Openbaar, zonder API-sleutel; partnernetwerk voor sneeuwobservaties.

| Dorp | WMO-ID | Meetplekhoogte |
| --- | --- | --- |
| Val Thorens | 07918 | 2283 m |
| Les Menuires | 07889 | 1800 m |
| Méribel — Mottaret | 07892 | 1700 m |
| Courchevel | 07893 | 1780 m |

Gebruik `validity_time` als echte meettijd, `ht_neige` in **meters** omrekenen naar centimeters. `reference_time` is bestandproductie en `insert_time` is verwerking, niet de meetdatum. WMO-ID's komen in de CSV ook zonder voorloopnul voor.

De adapter levert momenteel dalmetingen. Er is geen bevestigde koppeling van `ht_neige_alti` aan een specifieke top; dit veld wordt daarom niet automatisch als Saulire/Mont Vallon gebruikt. `ssfrai` heeft een meetperiode waarvan `-99` geen bevestigd 24-uursvenster is. Geen 24-uurtotaal afleiden uit totale sneeuwhoogte.

Eén download bedient vier dorpen. Het kleine verwerkte resultaat wordt een uur gecachet. De parser verwerkt gzip of reeds gedecomprimeerde CSV, leest in januari zo nodig maximaal één vorig jaar mee, en gebruikt een gezamenlijke timeout en groottelimieten. Bronfouten laten bestaande gegevens intact.

### Andere bronnen

- Sneeuwhoogte.nl weigerde verzoeken vanuit de productie-Worker met HTTP 403. De gecontroleerde oude opgaven blijven als opgeslagen reserve; de app doet geen automatische live-verzoeken meer naar die host.
- Skiinfo/OnTheSnow is onderzocht, maar niet aangesloten. Controleer rapportdatums: de Méribel-sneeuwpagina stond bij onderzoek nog op 18 april, ondanks een actuele weersverwachting op dezelfde pagina.
- Skiresort/Snow-Forecast kunnen dezelfde regionale Les 3 Vallées-opgave verspreiden. Behandel die niet als vier afzonderlijke dorpsmetingen of twee onafhankelijke bevestigingen.
- Open-Meteo blijft de bron voor de zeven dagen sneeuwverwachting, bij benaderde topcoördinaten/hoogte.

## Historie en projectie

- Historische ankers komen uit SNO en voor Méribel gedeeltelijk Powder Edition/SAFRAN-Crocus.
- Als een naburige maand ontbreekt, gebruikt de frontend het beschikbare gemiddelde voor de geselecteerde kalendermaand. Zo gebruikt Méribel begin december het decembergemiddelde, zonder een novemberwaarde te verzinnen.
- De projectie is een indicatie op basis van actuele sneeuw en historische seizoensvorm.
- Michael accepteert voor Méribel expliciet een actuele gebiedsmeting als basis voor de projectie, ook als het meetpunt niet exact Centre/Mont Vallon is.
- Trends vragen dezelfde bron/meetplek op opeenvolgende dagen. Een overstap naar Mottaret of Météo-France mag geen kunstmatige stijging/daling opleveren.

## Opslag en verversen

- SQLite-backed Durable Object: klasse `SnowObservations`, binding `SNOW_OBSERVATIONS`.
- Opslagsleutel: `last-valid-v1`; schemaVersion 1.
- Laatste geldige waarden blijven bewaard; dagelijkse historie bevat acht dagen.
- Pistes, liften, dalafdaling en laatste-sneeuwvalopgave worden ook met bron/datum bewaard.
- Oude voorspellingen en 24-uurtotalen worden niet als actuele data teruggezet.
- Publieke API alleen GET/HEAD; publieke POST-verzoeken kunnen geen sneeuwdata schrijven.
- API-responsecache: 15 minuten. Météo-France-broncache: 1 uur.
- Geopende pagina ververst elke 30 minuten.
- Cron: `17 */6 * * *`, dus elke zes uur ook zonder bezoekers.
- Bestaande binding en migratie `snow-observations-v1` behouden; geen nieuwe database/namespace nodig.

## Ontwikkelen, controleren en publiceren

```sh
npm ci
npm test
npm run check
```

- `npm test`: 64 controles bij deze overdracht, inclusief gzip/CSV, bronkeuze en herstel na een echte runtime-herstart met SQLite.
- `npm run check`: Wrangler-build/dry-run, geen publicatie.
- `npm run dev`: lokale Worker.
- GitHub `main` is verbonden met **Cloudflare Workers Builds**; een wijziging in `main` activeert de productiebuild.
- Controleer de Cloudflare-check voor de exacte gepubliceerde commit en vervolgens de live pagina/API. Alleen een geslaagde GitHub-write is geen bewijs dat de nieuwe versie al live staat.
- Geen authenticatiegegevens, persoonlijke tokens of Cloudflare-secrets zijn nodig in deze overdracht. Gebruik de bestaande verbinding; vraag pas om toegang als die daadwerkelijk ontbreekt.
- De vorige chat had een lokale Git-geschiedenis die afweek van GitHub; publicatie gebeurde via de Git Data API met de remote main als parent en `expected_sha` op refupdates. **Gebruik in Work een verse checkout van GitHub** en push geen oude scratch-geschiedenis over main.

## Kaarten die al aan Michael zijn gegeven

- IGN: https://cartes.gouv.fr/explorer-les-cartes/?c=6.60%2C45.35&l=GEOGRAPHICALGRIDSYSTEMS.MAPS.SCAN25TOUR%24GEOPORTAIL%3AOGC%3AWMTS%281%3B0.99%3B1%3B0%29&permalink=yes&w=MeasureLength%2CMousePosition%2CElevationPath&z=12
- Google Earth: https://earth.google.com/web/ — zoek Val Thorens/Méribel en kies 3D.
- IGN is geschikt voor hoogtelijnen, meten en een hoogteprofiel; Earth voor het ruimtelijke beeld van de dalen.
- De bekende pistekaart is een schuin bergpanorama. Op de gedeelde kaart ligt west grofweg rechts en noord linksonder; `O` staat voor het Franse `ouest`.

## Kopieerbare startprompt voor Work

```text
Ga verder met mijn PAL Ski 2027-webapp.
Repository: https://github.com/hound83/pal-ski-2027
Live: https://pal-ski-2027.hound83.workers.dev/

Lees eerst WORK_HANDOFF.md uit de actuele main en eventuele AGENTS.md-instructies. Gebruik een verse GitHub-checkout. Météo-France, de Méribel-reserve en de zichtbare naam Méribel zijn al toegevoegd; behoud die functionaliteit en de centrale opslag.

Ik wil de styling herkenbaarder Val Thorens maken. Werk het voorgestelde ontwerp concreet uit met een echte lokale winterfoto, pistebordachtige typografie en strakkere dorpsblokken. Hiervoor wil ik EERST een voorstel zien; voer die styling pas door nadat ik akkoord heb gegeven. Een expliciet akkoord in mijn nieuwe opdracht is voldoende, vraag dat dan niet opnieuw.

Houd de app compact en duidelijk voor mij en collega's, zonder veel voorbehouden. Werk goedgekeurde wijzigingen zelfstandig af, controleer ze doelgericht en zet ze daarna live via de bestaande GitHub/Cloudflare-koppeling.
```
