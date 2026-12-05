# Planet Signals

**Live at https://retrorix.github.io/planet-signals/**

Radio, aircraft, satellites and the ground itself — live in one place,
for any place on Earth. Eight major cities live on tabs (El Paso,
Minneapolis, Phoenix, Dallas, Denver, Los Angeles, Chicago, New York);
everything else is reached by searching or tapping the map, and any
place can be starred into a favorite that sits beside the tabs.

This is the standalone static edition of Planet Signals (the workshop
copy lives on as a Muse app). There is no server: the page fetches
every live source directly from the visitor's browser.

## What's inside

- **Map console** — Leaflet map on Esri basemaps (Dark / Satellite /
  Streets / Terrain), a layer switchboard with live counts (Places,
  Aircraft, Satellites/ISS, Stations, Airport, Weather radar, Earth
  signals), a full-screen mode, and Pick-a-place: tap anywhere and the
  place loads instantly, its name refining in place.
- **Dial** — the complete radio catalog for the place: TuneIn/RadioTime
  and Radio Browser merged and deduped by callsign, plus direct-source
  stations the catalogs miss (iHeart, Entravision, TUDN in El Paso).
  Nothing is pruned; the player falls through each station's stream
  variants (HLS via hls.js) before giving up.
- **Weather** — MET Norway everywhere (current detail, 24 hourly,
  7 daily, sunrise/sunset); for US places the full NWS layer: nearest
  station observation, every written forecast period, and alerts with
  full text. Animated RainViewer radar loop on the map while the
  Weather tab is active, with scrub/speed controls.
- **Airport** — nearest METAR-reporting airport with its latest
  observation, a LiveATC tower-comms front door, and (El Paso) the
  FAA tower-frequency chips. NOAA Weather Radio cards (WXK-25 in
  El Paso, the WXRadio state directory elsewhere).
- **Sky** — live ADS-B aircraft, ISS position, computed satellite
  passes (AMSAT TLEs propagated in the browser), NOAA space-weather Kp.
- **Earth** — USGS earthquakes, plus APRS and Meshtastic live-map
  front doors; WebSDR and RepeaterBook front doors live in the Dial.

## Browser-direct transport notes

Most sources are CORS-open and are fetched directly (Radio Browser,
MET Norway, NWS, USGS, SWPC, RainViewer, iHeart, Open-Meteo,
Nominatim). Three are not, and are handled openly rather than dropped:

- **TuneIn OPML** and **adsb.lol** send no CORS headers — they are
  fetched through public CORS relays (direct attempt first), with
  local caching (built dial 30 min, TuneIn stream resolutions 7 days,
  TLEs 20 h) keeping relay traffic rare.
- **aviationweather.gov** sends no CORS headers — airport discovery
  uses a bundled copy of AWC's own published station cache
  (`assets/stations-index.json`, 7,746 METAR stations), and the METAR
  itself is read as raw text from MET Norway's tafmetar service (the
  same reports) with VATSIM as backup; decoded fields and flight
  category are computed locally.
- Timezones for dropped pins come from the bundled `tz-lookup`
  dataset instead of a lookup service.

HTTP-only radio streams keep the player's HTTPS-first fallthrough: an
HTTPS upgrade is tried before the plain-HTTP variant (which secure
pages block).

## Build

```sh
bun install
bun run build   # writes index.html assets into ./assets/
```

Sources live in `src/` (React + Leaflet + hls.js + satellite.js);
`src/api.ts` is the whole data layer — every action from the original
server module, converted to browser fetches with its merge, filter
and fallback logic intact. GitHub Pages serves the repo root.
