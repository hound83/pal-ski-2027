# PAL Ski 2027 – Snow Tracker

⛷️ **[Open PAL Ski 2027 – Snow Tracker](https://pal-ski-2027.hound83.workers.dev)**

Hosted on Cloudflare Workers.

Open public/index.html for an offline preview, or deploy the full Worker for live updates.

## Cloudflare
1. Install Node.js (LTS).
2. In this directory: `npm install`, `npx wrangler login`, `npm run deploy`.
3. Share the workers.dev address printed by Wrangler. No API key or visitor login needed.

The Worker reads official resort HTML (Snowfall row) and Open-Meteo daily snowfall model data at approximate summit coordinates, caching results for 15 minutes. The browser refreshes every 30 minutes while open. The interface uses local storage for previous-day trends; these will be unknown on a first visit. The HTML parser must be tested against the live raw source after deployment: its markup may change. It fails closed if no recognized table is found. The all-zero placeholder is treated as unknown. No official report is replaced with model depth. No server-side history is collected in this version. The offline snapshot is explicitly dated 4 December 2026. Historic anchors use SNO three seasons, plus Powder Edition for Méribel Centre valley; Méribel projections withheld due to comparability gaps. The earlier Val Thorens station curve is not included because the full series was not independently verified. Forecast is not avalanche guidance. Check source terms before public distribution. Open-Meteo free API is for non-commercial use; attribution is included.
