# PAL Ski 2027 – Snow Tracker

⛷️ **[Open PAL Ski 2027 – Snow Tracker](https://pal-ski-2027.hound83.workers.dev)**

Hosted on Cloudflare Workers. A compact Dutch snow dashboard for the PAL trip, 31 March–5 April 2027.

## In the app

- Snow depth in the valley and at the top for Val Thorens, Les Menuires, Méribel and Courchevel.
- Historical markers, an adjustable projection date and trends compared with yesterday.
- Snowfall in the last 24 hours and the forecast for the coming seven days.
- Open pistes / total, with extra village details: pistes, lifts, valley descent, last snowfall, measurement dates, sources and official webcams.
- An Eten & uitgaan tab with village restaurants grouped by cuisine, piste lunch stops grouped by ski area and nightlife, with links to venue information or maps.
- Village venues show Google and Tripadvisor ratings where available, with estimated price brackets and walking distances. The default order is alphabetical. Each category can be sorted and reset separately, and the page also supports sorting across village venues by name, distance, or price in either direction. Walking distances are calculated locally from OpenStreetMap footpaths and streets and rounded for display.
- Click anywhere on a village card to open or close its details. Source and webcam links remain independently clickable. All cards start collapsed.
- The alpine styling and Cloudflare Web Analytics are retained.

## Sources and fallback

The Worker fetches each official [Les 3 Vallées weather report](https://www.les3vallees.com/en/live/weather). It selects the newest dated measurement per height. A valid older observation is retained when a source is missing or fails.

The initial saved observations include the actual [Sneeuwhoogte.nl resort reports](https://www.sneeuwhoogte.nl/overzicht/frankrijk/savoie/les-trois-vall%C3%A9es) checked on 4 December 2026, with their original report times. These provide a last-known fallback and are explicitly marked as saved when no live measurement is available. Sneeuwhoogte.nl returns HTTP 403 to the deployed Worker, so it is not used as an automatic live feed.

Official values are checked against their reported station. On the same date, the Méribel valley API prefers Lumiplan's Mottaret Centre (1800 m), then Météo-France's Mottaret station (1700 m), then Méribel Centre (1450 m). The dashboard valley card uses the 1800 m Mottaret reading and labels the valley with Mottaret's 1750 m ski-map elevation. The measurement details show the actual station, altitude and bulletin date. Mont Vallon has summit priority on the same date, followed by Saulire.

Sneeuwhoogte.nl publishes resort-level valley/mountain figures. Those saved values keep their source and date. The Méribel valley projection requires a current reading from Mottaret at 1800 m.

### Météo-France reserve observations

The public [Météo-France partner snow network](https://www.data.gouv.fr/datasets/archive-reseau-nivo-meteorologique) supplies an additional valley-depth observation for each resort. One annual CSV download serves all four resorts; the Worker caches the parsed snapshot for one hour. The archive is public and requires no API key. Attribution is retained through the source link.

| Resort | WMO station ID | Actual station elevation |
| --- | --- | --- |
| Val Thorens | 07918 | 2283 m |
| Les Menuires | 07889 | 1800 m |
| Méribel (Mottaret observation) | 07892 | 1700 m |
| Courchevel | 07893 | 1780 m |

Snow depth is converted from metres to centimetres. The individual record's `validity_time` determines its observation date and time. A more recent valid observation date takes precedence. On equal dates the validated official resort measurement normally has priority, followed by Lumiplan, Météo-France and the saved Sneeuwhoogte report, with the Méribel valley preference described above. Selection happens independently per height.

The archive's summit field has no confirmed matching station identity, so this adapter contributes valley depth only. It does not derive 24-hour snow or a last-snowfall date from the total depth. Original measurement times and station metadata remain intact in durable storage. Missing or invalid source fields cannot erase a previous valid report.

Piste and lift counts come from the official [Lumiplan](https://www.lumiplan.com/smart-tourism-ski/stations-temps-reel) resort inventories. The day bulletin supplies confirmed openings when lifts or pistes are operating. After closing, a published evening schedule supplies the plan for the next ski day. The plan remains visible until a new day bulletin confirms openings. The four piste difficulty totals use the same inventory and resort coverage as the overall piste count. Saved opening and valley-descent reports retain their original date and source.

The valley links panel uses the [Les 3 Vallées opening report](https://www.les3vallees.com/en/live/lifts-and-trails-opening). A separate trigger checks it every 15 minutes from 06:00 through 16:45 UTC. Confirmed openings are kept in shared storage for the French calendar day, separately for each direction and named link. Outside the published hours, a previously confirmed opening can be shown as Vandaag open geweest. Morgen gepland requires a matching entry in Lumiplan's evening bulletin for the following day. If only a generic closed status is available after hours, the daytime status remains unknown.

The date of the last snowfall is separate from the 24-hour amount. An event total is never presented as a rolling 24-hour measurement. Zero is inferred only when a valid current-day source explicitly dates the last snowfall before yesterday. Otherwise an unavailable 24-hour total remains unknown. Open-Meteo supplies the seven-day snowfall forecast at approximate summit coordinates, independently of measured depth.

Historic anchors use SNO's three-season monthly figures. The Mottaret valley reference uses the median modelled snow heights from [Météo-France](https://www.data.gouv.fr/datasets/donnees-de-modele-de-simulation-nivologique) for the Vanoise (massif 10) at 1800 m on flat terrain, in 15-day windows around the monthly anchors over winters 2006/07 through 2025/26. Projections are illustrative. If one adjacent monthly anchor is missing, the available average for the selected calendar month is used.

## Saved observations and refresh

A SQLite-backed Cloudflare Durable Object stores the last valid measurement for each height and a rolling fourteen days of dated observations for the chart and yesterday's trend. Verified Météo-France archive rows can fill valley history without replacing the current report. The initial chart also has a fixed set of historical averages for gaps from November 21 through December 4, 2026. These averages stay separate from observations and never fill new dates. Piste/lift/descent status and last-snowfall reports are also retained with their dates. Forecasts and 24-hour amounts are never restored from an old depth record.

The checked initial observations fill gaps in storage without replacing newer reports. They contain no forecast or rolling 24-hour amount. Once live data arrives, it takes precedence according to its date and source.

The Worker refreshes on demand with a five-minute response cache. A scheduled refresh runs every six hours, including when nobody is visiting. The open page refreshes every five minutes. Browser storage provides an additional local fallback; a browser-storage error does not interrupt fresh data.

The Durable Object binding and migration in wrangler.toml are provisioned by deployment. No manual namespace/database ID is required. The storage write path is private to the Worker; public requests cannot submit measurements. If server storage is unavailable, live source data continues to work.

## Cloudflare deployment

This repository is connected to Cloudflare Workers Builds; production changes deploy from main.

For a local checkout, use Node.js 22 or later:

1. Run npm ci.
2. Run npm test and npm run check.
3. For local development, run npm run dev.
4. To deploy manually, authenticate with npx wrangler login, then run npm run deploy.

The npm run check command builds the Worker and validates bindings without publishing. The migration tag snow-observations-v1 creates the SQLite-backed SnowObservations class. Keep that migration in subsequent deployments.

Open public/index.html directly for the explicitly dated offline demo. The deployed page never fills missing live data with that demo.

## Verification

npm test includes source parser tests based on captured HTML/CSV extracts, compressed-archive parsing, date/station/zero validation, source-priority and partial-failure tests, bounded daily history, frontend behavior, and a Workerd/Miniflare integration test. The integration test writes to SQLite, stops the runtime, restarts it with the same storage and failed upstream sources, and verifies the original observations survive. It also checks that public POST requests cannot write observations.

Live source pages can change their HTML. Parsers fail closed and use the backup or saved observation instead of silently assigning unrelated values. Source and date remain available by opening the village details.


## Continue development in Work

See [WORK_HANDOFF.md](WORK_HANDOFF.md) for the current behavior, deployment workflow, user preferences and the proposed Val Thorens styling awaiting approval.
