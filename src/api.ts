// Planet Signals — browser-side data layer (GitHub Pages port).
//
// This is the Muse app's server-actions module with every action
// converted to a direct browser fetch — there is no server in the
// middle any more. The merge/dedupe/transformation logic is the
// server's, unchanged; only the transport differs:
//
//   Direct (the source sends Access-Control-Allow-Origin: *):
//     Radio Browser, MET Norway (forecast, sunrise, METAR text),
//     NWS api.weather.gov, USGS, NOAA SWPC, RainViewer, iHeart,
//     Open-Meteo geocoding, Nominatim, VATSIM METAR backup.
//   Via public CORS relays (the source sends no CORS headers, so a
//   browser fetch is blocked outright):
//     TuneIn/RadioTime OPML and api.adsb.lol — tried direct first,
//     then the relay chain in RELAYS. Aggressive local caching
//     (the server's cache keys/TTLs, kept in localStorage) means
//     relays are touched rarely: the TLE file for 20 h, a built
//     dial for 30 min, each TuneIn stream resolution for 7 days.
//   aviationweather.gov also blocks browser CORS. Rather than
//   relay its API, the port bundles AWC's own published station
//   cache (7,746 METAR stations: id, name, lat, lon) as a static
//   asset for airport discovery, and reads the METAR itself from
//   MET Norway's tafmetar service (the same reports, CORS-open),
//   with VATSIM as backup; the decoded fields and flight category
//   are parsed locally from the raw METAR.
//   timeapi.io (the server's timezone lookup) is replaced by the
//   bundled tz-lookup dataset — offline and instant.

import * as satellite from "satellite.js";
import tzLookup from "tz-lookup";

// ---------- transport ----------

function timeoutSignal(ms: number): AbortSignal {
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), ms);
  return ctl.signal;
}

async function fetchText(
  url: string,
  timeoutMs = 9000,
  headers: Record<string, string> = {},
): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "*/*", ...headers },
      signal: timeoutSignal(timeoutMs),
      redirect: "follow",
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string, timeoutMs = 9000): Promise<T | null> {
  const text = await fetchText(url, timeoutMs, { Accept: "application/json" });
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

// Retries for the core branches: individual upstream fetches fail
// intermittently (a large payload's first attempt through a slow or
// congested connection stalls most often), and a dropped branch
// used to leave a whole panel silently empty for that load. Three
// attempts with a short backoff — the server ran two; the browser
// port faces the raw internet, so it gets one more.
async function fetchJsonRetry<T>(url: string, timeoutMs = 9000): Promise<T | null> {
  // Porting adaptation: the server's 9–12 s timeouts were tuned for
  // its datacenter egress, where these APIs answer in ~2 s. A
  // browser on a home/mobile connection (or a congested proxy) can
  // legitimately need longer, and an aborted-then-null fetch is
  // indistinguishable from a dead source — so core-branch fetches
  // get a 20 s floor per attempt.
  const eff = Math.max(timeoutMs, 20000);
  const first = await fetchJson<T>(url, eff);
  if (first !== null) return first;
  await new Promise((r) => setTimeout(r, 400));
  const second = await fetchJson<T>(url, eff);
  if (second !== null) return second;
  await new Promise((r) => setTimeout(r, 900));
  return fetchJson<T>(url, eff);
}

// Public CORS relays, in order, for the sources that send no
// Access-Control-Allow-Origin header (TuneIn OPML, adsb.lol, AMSAT).
// A relay that is down or rate-limiting simply falls through to the
// next; every payload fetched this way is cached locally, so the
// chain is exercised as rarely as the data allows.
const RELAYS: ((u: string) => string)[] = [
  (u) => `https://api.cors.lol/?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
];

async function fetchTextSmart(url: string, timeoutMs = 12000): Promise<string | null> {
  const direct = await fetchText(url, Math.min(timeoutMs, 8000));
  if (direct !== null) return direct;
  // Race the relays in parallel: sequentially walking three slow
  // relays per request made a single dead relay cost its full
  // timeout on every call, and a dial build issues dozens of calls.
  try {
    return await Promise.any(
      RELAYS.map(async (relay) => {
        const via = await fetchText(relay(url), timeoutMs + 4000);
        if (via !== null && via.length > 0) return via;
        throw new Error("relay miss");
      }),
    );
  } catch {
    return null;
  }
}

async function fetchJsonSmart<T>(url: string, timeoutMs = 12000): Promise<T | null> {
  const text = await fetchTextSmart(url, timeoutMs);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function fetchJsonSmartRetry<T>(url: string, timeoutMs = 12000): Promise<T | null> {
  const first = await fetchJsonSmart<T>(url, timeoutMs);
  if (first !== null) return first;
  await new Promise((r) => setTimeout(r, 400));
  return fetchJsonSmart<T>(url, timeoutMs);
}

// Run an async fn over items with bounded concurrency — the upstream
// sources fall over when 40 stream checks fire at once, so the radio
// pipeline works in small waves.
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length) as R[];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, () => worker()),
  );
  return out;
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---------- cache helpers (localStorage; the server's sqlite kv
// cache with the same keys and TTL semantics) ----------

const CACHE_PREFIX = "ps-cache:";

function cacheGet(key: string, maxAgeMs: number): string | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { t: number; v: string };
    if (typeof parsed.t !== "number" || typeof parsed.v !== "string") return null;
    if (Date.now() - parsed.t > maxAgeMs) return null;
    return parsed.v;
  } catch {
    return null;
  }
}

function cachePut(key: string, value: string): void {
  try {
    localStorage.setItem(
      CACHE_PREFIX + key,
      JSON.stringify({ t: Date.now(), v: value }),
    );
  } catch {
    // Quota: drop the whole data cache (never the app's own ps:*
    // settings) and retry once. Cache is an optimization; never
    // fail the request over it.
    try {
      const doomed: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(CACHE_PREFIX)) doomed.push(k);
      }
      for (const k of doomed) localStorage.removeItem(k);
      localStorage.setItem(
        CACHE_PREFIX + key,
        JSON.stringify({ t: Date.now(), v: value }),
      );
    } catch {
      /* cache is best-effort */
    }
  }
}

// ---------- shared types (mirror the server's response schemas) ----

type NullableNum = number | null;

export type PlaceArgs = {
  lat: number;
  lon: number;
  tz: string;
  countryCode: string;
  airportIcao: string;
};

export type WeatherData = {
  ok: boolean;
  source: string;
  current: {
    tempC: number;
    symbol: string;
    windMs: NullableNum;
    windDir: NullableNum;
    gustMs: NullableNum;
    humidity: NullableNum;
    pressure: NullableNum;
    precipMm: NullableNum;
    precipProb: NullableNum;
    feelsLikeC: NullableNum;
    dewPointC: NullableNum;
    cloudPct: NullableNum;
    uvIndex: NullableNum;
  } | null;
  observed: {
    station: string;
    time: string;
    textDescription: string;
    tempC: NullableNum;
    dewPointC: NullableNum;
    humidity: NullableNum;
    windDir: NullableNum;
    windKt: NullableNum;
    gustKt: NullableNum;
    pressureHpa: NullableNum;
    visibilityKm: NullableNum;
    feelsLikeC: NullableNum;
  } | null;
  sun: { sunrise: string; sunset: string } | null;
  todayLabel: string | null;
  todayMinC: NullableNum;
  todayMaxC: NullableNum;
  todaySymbol: string | null;
  hourly: {
    time: string;
    tempC: number;
    symbol: string;
    precipMm: NullableNum;
    precipProb: NullableNum;
    windMs: NullableNum;
    windDir: NullableNum;
    humidity: NullableNum;
  }[];
  daily: {
    date: string;
    minC: NullableNum;
    maxC: NullableNum;
    symbol: string;
    precipMm: NullableNum;
    precipProb: NullableNum;
  }[];
  periods: {
    name: string;
    startTime: string;
    isDaytime: boolean;
    tempC: number;
    shortForecast: string;
    detailedForecast: string;
    windSpeed: string;
    windDirection: string;
    precipProb: NullableNum;
  }[];
  alerts: {
    event: string;
    severity: string;
    headline: string;
    ends: string | null;
    onset: string | null;
    description: string;
    instruction: string | null;
    areaDesc: string;
    senderName: string;
  }[];
};

export type AircraftData = {
  ok: boolean;
  count: number;
  list: {
    hex: string;
    callsign: string;
    type: string;
    lat: number;
    lon: number;
    track: NullableNum;
    altFt: NullableNum;
    ground: boolean;
    speedKt: NullableNum;
  }[];
};

export type SkyData = {
  iss: {
    lat: number;
    lon: number;
    altKm: number;
    velocityKmh: number;
    distanceKm: number;
  } | null;
  passes: {
    sat: string;
    rise: string;
    peak: string;
    set: string;
    maxEl: number;
  }[];
  kp: NullableNum;
};

export type AirportData = {
  icao: string;
  name: string;
  distanceKm: number;
  lat: number;
  lon: number;
  metar: {
    raw: string;
    obsTime: string;
    tempC: NullableNum;
    dewpC: NullableNum;
    windDir: NullableNum;
    windKt: NullableNum;
    visib: string | null;
    cover: string | null;
    fltCat: string | null;
  } | null;
} | null;

export type QuakeData = {
  mag: NullableNum;
  place: string;
  time: string;
  url: string;
  distanceKm: number;
  lat: number;
  lon: number;
}[];

export type WeatherResp = { fetchedAt: string; weather: WeatherData };
export type SkyResp = { fetchedAt: string; aircraft: AircraftData; sky: SkyData };
export type GroundResp = { fetchedAt: string; airport: AirportData; quakes: QuakeData };

export type StationData = {
  name: string;
  callsign: string | null;
  freq: string | null;
  streams: string[];
  sources: string[];
  homepage: string | null;
  favicon: string | null;
  bitrate: number | null;
  tags: string | null;
  lat: number | null;
  lon: number | null;
};

export type StationsResp = {
  stations: StationData[];
  checkedAt: string;
  candidates: number;
};

export type SearchResp = {
  results: {
    name: string;
    region: string;
    country: string;
    countryCode: string;
    lat: number;
    lon: number;
    tz: string;
  }[];
};

export type ReverseResp = {
  name: string;
  region: string;
  country: string;
  countryCode: string;
  tz: string;
};

export type RadarResp = {
  host: string;
  path: string | null;
  time: number | null;
  frames: { time: number; path: string }[];
};

// ---------- satellites ----------

type TleEntry = { name: string; line1: string; line2: string };

async function loadTles(): Promise<TleEntry[]> {
  const cached = cacheGet("tle:nasabare", 20 * 3600 * 1000);
  let text = cached;
  if (!text) {
    text = await fetchTextSmart("https://www.amsat.org/tle/current/nasabare.txt", 15000);
    if (text) cachePut("tle:nasabare", text);
  }
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  const out: TleEntry[] = [];
  for (let i = 0; i + 2 < lines.length + 1; i++) {
    const name = (lines[i] ?? "").trim();
    const l1 = lines[i + 1] ?? "";
    const l2 = lines[i + 2] ?? "";
    if (name && l1.startsWith("1 ") && l2.startsWith("2 ")) {
      out.push({ name, line1: l1.trim(), line2: l2.trim() });
      i += 2;
    }
  }
  return out;
}

function propagate(
  tle: TleEntry,
  when: Date,
): { lat: number; lon: number; altKm: number; velocityKmh: number } | null {
  try {
    const rec = satellite.twoline2satrec(tle.line1, tle.line2);
    const pv = satellite.propagate(rec, when);
    if (!pv || typeof pv.position === "boolean") return null;
    const gmst = satellite.gstime(when);
    const geo = satellite.eciToGeodetic(pv.position, gmst);
    const v = pv.velocity;
    const vKmh = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) * 3600;
    return {
      lat: satellite.degreesLat(geo.latitude),
      lon: satellite.degreesLong(geo.longitude),
      altKm: geo.height,
      velocityKmh: vKmh,
    };
  } catch {
    return null;
  }
}

function nextPass(
  tle: TleEntry,
  lat: number,
  lon: number,
  fromMs: number,
): SkyData["passes"][number] | null {
  const rec = (() => {
    try {
      return satellite.twoline2satrec(tle.line1, tle.line2);
    } catch {
      return null;
    }
  })();
  if (!rec) return null;
  const observer = {
    longitude: satellite.degreesToRadians(lon),
    latitude: satellite.degreesToRadians(lat),
    height: 0.1,
  };
  // 60 s steps over 24 h (the server's proven scan density).
  const stepMs = 60 * 1000;
  const horizonMs = fromMs + 24 * 3600 * 1000;
  let prevEl = -90;
  let riseMs: number | null = null;
  let peakMs = 0;
  let peakEl = -90;
  for (let t = fromMs; t < horizonMs; t += stepMs) {
    const when = new Date(t);
    let el = -90;
    try {
      const pv = satellite.propagate(rec, when);
      if (pv && typeof pv.position !== "boolean") {
        const look = satellite.ecfToLookAngles(
          observer,
          satellite.eciToEcf(pv.position, satellite.gstime(when)),
        );
        el = satellite.radiansToDegrees(look.elevation);
      }
    } catch {
      el = -90;
    }
    if (riseMs === null) {
      if (prevEl <= 0 && el > 0) {
        riseMs = t;
        peakMs = t;
        peakEl = el;
      }
    } else {
      if (el > peakEl) {
        peakEl = el;
        peakMs = t;
      }
      if (el <= 0) {
        if (peakEl >= 10) {
          return {
            sat: tle.name,
            rise: new Date(riseMs).toISOString(),
            peak: new Date(peakMs).toISOString(),
            set: new Date(t).toISOString(),
            maxEl: Math.round(peakEl),
          };
        }
        riseMs = null;
        peakEl = -90;
      }
    }
    prevEl = el;
  }
  return null;
}

// ---------- radio ----------
//
// The dial is the COMPLETE catalog the merged sources have for a
// place — TuneIn/RadioTime + Radio Browser, merged and deduped by
// callsign (or normalized name). Nothing is pruned by a stream probe:
// a station that exists in either source is listed, and every stream
// URL any source offers for it is kept as a playback variant, ordered
// best-first. The client player falls back through a station's
// variants before giving up on it, so a dead or expired-token URL
// costs a few seconds, not the station.

type MergedStation = {
  name: string;
  callsign: string | null;
  freq: string | null;
  streams: string[];
  sources: string[];
  homepage: string | null;
  favicon: string | null;
  bitrate: number | null;
  tags: string | null;
  lat: number | null;
  lon: number | null;
  priority: number;
};

function callsignOf(name: string): string | null {
  const m = name.toUpperCase().match(/\b([KW][A-Z]{2,3})\b/);
  return m?.[1] ?? null;
}

function freqOf(name: string): string | null {
  const m = name.match(/\b(\d{2,3}\.\d)\s*(FM)?\b/) ?? name.match(/\b(\d{3,4})\s*AM\b/i);
  if (!m) return null;
  return m[0].toUpperCase().includes("AM") ? `${m[1]} AM` : `${m[1]} FM`;
}

const US_STATE_NAMES = [
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado",
  "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho",
  "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana",
  "maine", "maryland", "massachusetts", "michigan", "minnesota",
  "mississippi", "missouri", "montana", "nebraska", "nevada",
  "new hampshire", "new jersey", "new mexico", "new york",
  "north carolina", "north dakota", "ohio", "oklahoma", "oregon",
  "pennsylvania", "rhode island", "south carolina", "south dakota",
  "tennessee", "texas", "utah", "vermont", "virginia", "washington",
  "west virginia", "wisconsin", "wyoming", "district of columbia",
];

function normalizeName(name: string): string {
  return name
    .toUpperCase()
    .replace(/\b\d{2,3}\.\d\b/g, " ")
    .replace(/\b\d{3,4}\s?AM\b/g, " ")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s(FM|AM|HD\d?)$/, "")
    .trim();
}

// Order a station's raw stream URLs into playback variants, most
// durable first (see the server module for the full rationale):
// StreamTheWorld's bare livestream-redirect endpoint leads, https
// upgrades precede their http originals, and a bare-URL variant
// trails any URL whose long query string looks like expiring tokens.
function orderVariants(raw: string[]): string[] {
  const out: string[] = [];
  const push = (u: string) => {
    if (u && !out.includes(u)) out.push(u);
  };
  for (const url of raw) {
    if (!/^https?:\/\//i.test(url)) continue;
    if (/playerservices\.streamtheworld\.com\/api\/livestream-redirect\//i.test(url)) {
      const bare = url.split("?")[0] as string;
      if (bare.startsWith("http://")) {
        push(`https://${bare.slice("http://".length)}`);
      }
      push(bare);
      push(url);
      continue;
    }
    if (url.startsWith("http://")) {
      push(`https://${url.slice("http://".length)}`);
      push(url);
    } else {
      push(url);
    }
    const q = url.indexOf("?");
    if (q > 0 && url.length - q > 40) push(url.slice(0, q));
  }
  return out.slice(0, 6);
}

function parseOpmlAudio(
  xml: string,
): {
  text: string;
  subtext: string;
  guideId: string;
  image: string | null;
  streamType: string | null;
}[] {
  const out: {
    text: string;
    subtext: string;
    guideId: string;
    image: string | null;
    streamType: string | null;
  }[] = [];
  const clean = (s: string) =>
    s.replace(/&amp;/g, "&").replace(/&apos;/g, "'").replace(/&quot;/g, '"');
  const re = /<outline[^>]*type="audio"[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const tag = m[0];
    const text = /text="([^"]*)"/.exec(tag)?.[1] ?? "";
    const subtext = /subtext="([^"]*)"/.exec(tag)?.[1] ?? "";
    const guideId = /guide_id="([^"]*)"/.exec(tag)?.[1] ?? "";
    const image = /image="([^"]*)"/.exec(tag)?.[1] ?? null;
    const streamType = /stream_type="([^"]*)"/.exec(tag)?.[1] ?? null;
    if (text && guideId) {
      out.push({ text: clean(text), subtext: clean(subtext), guideId, image, streamType });
    }
  }
  return out;
}

// StreamTheWorld mount identity: reducing a mount to its station
// stem lets the merge recognize one station behind different brand
// names across sources.
function streamMountKey(url: string): string | null {
  if (!/streamtheworld\.com/i.test(url)) return null;
  const seg = url.split("?")[0]?.split("/").filter(Boolean).pop() ?? "";
  let stem = seg
    .replace(/\.(mp3|aac|pls|m3u8)$/i, "")
    .replace(/(_SC|_ADP)$/i, "")
    .toUpperCase();
  for (;;) {
    const next = stem.replace(/(AAC|MP3|FM|AM)$/, "");
    if (next === stem || next.length < 3) break;
    stem = next;
  }
  return stem.length >= 3 ? stem : null;
}

// Resolve a TuneIn guide id to every stream URL TuneIn offers for it.
// TuneIn is reached through the relay chain (no CORS headers), so a
// successful resolution is cached for 7 days — a station's streams
// change rarely, and this keeps repeat dial builds off the relays.
async function resolveTuneInStreams(guideId: string): Promise<string[]> {
  const cacheKey = `tune:${guideId}`;
  const cached = cacheGet(cacheKey, 7 * 24 * 3600 * 1000);
  if (cached) {
    try {
      const urls = JSON.parse(cached) as string[];
      if (Array.isArray(urls)) return urls;
    } catch {
      /* fall through */
    }
  }
  const body = await fetchTextSmart(
    `https://opml.radiotime.com/Tune.ashx?id=${encodeURIComponent(guideId)}&formats=mp3,aac,ogg`,
    8000,
  );
  if (!body) return [];
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^https?:\/\//i.test(l));
  const first = lines[0];
  if (!first) return [];
  let out: string[];
  if (/\.(pls|m3u)($|\?)/i.test(first)) {
    const playlist = await fetchTextSmart(first, 6000);
    if (!playlist) return [];
    out = playlist
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//i.test(l) && !l.startsWith("#"))
      .slice(0, 3);
  } else {
    out = lines.slice(0, 3);
  }
  if (out.length > 0) cachePut(cacheKey, JSON.stringify(out));
  return out;
}

// Probe one stream URL: does it answer with playable content? The
// browser version of the server's byte-probe: an HLS playlist is
// fetched and must contain #EXTM3U (any CDN serving HLS to hls.js
// must be CORS-open for playback anyway); a direct audio stream is
// probed with an <audio> element, because playback itself needs no
// CORS even though fetch() would be blocked. Used ONLY to gate the
// three direct-source El Paso stations, exactly as on the server.
function audioProbe(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const audio = new Audio();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      try {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      } catch {
        /* ignore */
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    audio.addEventListener("canplay", () => {
      clearTimeout(timer);
      finish(true);
    });
    audio.addEventListener("error", () => {
      clearTimeout(timer);
      finish(false);
    });
    audio.preload = "auto";
    audio.src = url;
    audio.load();
  });
}

async function streamAnswers(url: string, timeoutMs = 8000): Promise<boolean> {
  const isPlaylist = /\.m3u8($|\?)/i.test(url);
  for (let attempt = 0; attempt < 2; attempt++) {
    const budget = attempt === 0 ? timeoutMs : Math.round(timeoutMs * 1.5);
    try {
      if (isPlaylist) {
        const text = await fetchText(url, budget);
        if (text && text.includes("#EXTM3U")) return true;
      } else if (await audioProbe(url, budget)) {
        return true;
      }
    } catch {
      /* retry once, then report unanswered */
    }
  }
  return false;
}

// Resolve an iHeart station by its numeric id through iHeart's own
// live-stations index (CORS-open) — iHeart does not feed TuneIn or
// Radio Browser, so its stations are invisible to both catalogs.
async function resolveIHeartStation(id: number): Promise<{
  name: string;
  callsign: string;
  freq: string;
  description: string | null;
  streams: string[];
  homepage: string | null;
  favicon: string | null;
} | null> {
  const data = await fetchJson<{
    hits?: {
      name?: string;
      callLetters?: string;
      freq?: string;
      band?: string;
      description?: string;
      isActive?: boolean;
      streams?: {
        hls_stream?: string;
        secure_hls_stream?: string;
        shoutcast_stream?: string;
        secure_shoutcast_stream?: string;
      };
      website?: string;
      logo?: string;
    }[];
  }>(`https://api.iheart.com/api/v2/content/liveStations/${id}`, 9000);
  const hit = data?.hits?.[0];
  if (!hit || hit.isActive === false) return null;
  const callsign = (hit.callLetters ?? "").replace(/-(FM|AM)$/i, "").toUpperCase();
  if (!callsign) return null;
  const streams = [
    hit.streams?.secure_hls_stream,
    hit.streams?.hls_stream,
    hit.streams?.secure_shoutcast_stream,
    hit.streams?.shoutcast_stream,
  ].filter((u): u is string => !!u);
  if (streams.length === 0) return null;
  const freq = hit.freq
    ? `${hit.freq} ${hit.band === "AM" ? "AM" : "FM"}`
    : null;
  return {
    name: hit.name ?? callsign,
    callsign,
    freq: freq ?? "",
    description: hit.description ?? null,
    streams,
    homepage: hit.website ?? null,
    favicon: hit.logo ?? null,
  };
}

// ---------- weather ----------

async function computeWeather(args: PlaceArgs): Promise<WeatherData> {
  const { lat, lon } = args;

  type MetDetails = {
    air_temperature?: number;
    apparent_air_temperature?: number;
    wind_speed?: number;
    wind_from_direction?: number;
    wind_speed_of_gust?: number;
    relative_humidity?: number;
    air_pressure_at_sea_level?: number;
    dew_point_temperature?: number;
    cloud_area_fraction?: number;
    ultraviolet_index_clear_sky?: number;
  };
  type MetBlock = {
    summary: { symbol_code: string };
    details: {
      precipitation_amount?: number;
      probability_of_precipitation?: number;
    };
  };
  const metP = fetchJsonRetry<{
    properties: {
      timeseries: {
        time: string;
        data: {
          instant: { details: MetDetails };
          next_1_hours?: MetBlock;
          next_6_hours?: MetBlock;
          next_12_hours?: { summary: { symbol_code: string } };
        };
      }[];
    };
  }>(
    `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${lat}&lon=${lon}`,
    10000,
  );

  const alertsP =
    args.countryCode === "US"
      ? fetchJsonRetry<{
          features?: {
            properties: {
              event: string;
              severity?: string;
              headline?: string;
              ends?: string | null;
              expires?: string | null;
              onset?: string | null;
              description?: string | null;
              instruction?: string | null;
              areaDesc?: string | null;
              senderName?: string | null;
            };
          }[];
        }>(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, 12000)
      : Promise.resolve(null);

  // NWS detail (US only): written forecast periods, hourly rain
  // chances, and the nearest station's actual observation.
  type NwsPeriod = {
    name: string;
    startTime: string;
    isDaytime: boolean;
    temperature: number;
    temperatureUnit: string;
    windSpeed: string;
    windDirection: string;
    shortForecast: string;
    detailedForecast: string;
    probabilityOfPrecipitation?: { value: number | null } | null;
    dewpoint?: { value: number | null } | null;
    relativeHumidity?: { value: number | null } | null;
  };
  type NwsBundle = {
    periods: NwsPeriod[];
    hourlyByHour: Map<string, { precipProb: number | null; humidity: number | null }>;
    observed: WeatherData["observed"];
  };
  const nwsP: Promise<NwsBundle | null> =
    args.countryCode === "US"
      ? (async (): Promise<NwsBundle | null> => {
          type PointsProps = {
            forecast?: string;
            forecastHourly?: string;
            observationStations?: string;
          };
          const pointsKey = `nws-points:${lat.toFixed(2)},${lon.toFixed(2)}`;
          let props: PointsProps | null = null;
          const cachedPoints = cacheGet(pointsKey, 24 * 3600 * 1000);
          if (cachedPoints) {
            try {
              props = JSON.parse(cachedPoints) as PointsProps;
            } catch {
              props = null;
            }
          }
          if (!props) {
            const points = await fetchJsonRetry<{ properties: PointsProps }>(
              `https://api.weather.gov/points/${lat},${lon}`,
              12000,
            );
            if (!points?.properties) return null;
            props = points.properties;
            cachePut(pointsKey, JSON.stringify(props));
          }
          const [fc, fch, stList] = await Promise.all([
            props.forecast
              ? fetchJsonRetry<{ properties: { periods: NwsPeriod[] } }>(props.forecast, 12000)
              : Promise.resolve(null),
            props.forecastHourly
              ? fetchJsonRetry<{ properties: { periods: NwsPeriod[] } }>(props.forecastHourly, 12000)
              : Promise.resolve(null),
            props.observationStations
              ? fetchJsonRetry<{
                  features?: { properties: { stationIdentifier?: string } }[];
                }>(props.observationStations, 12000)
              : Promise.resolve(null),
          ]);
          const hourlyByHour = new Map<
            string,
            { precipProb: number | null; humidity: number | null }
          >();
          for (const p of fch?.properties.periods ?? []) {
            hourlyByHour.set(new Date(p.startTime).toISOString().slice(0, 13), {
              precipProb: p.probabilityOfPrecipitation?.value ?? null,
              humidity: p.relativeHumidity?.value ?? null,
            });
          }
          let observed: WeatherData["observed"] = null;
          const stationId =
            stList?.features?.[0]?.properties.stationIdentifier ?? null;
          if (stationId) {
            type ObsVal = { value: number | null } | null | undefined;
            const obs = await fetchJsonRetry<{
              properties: {
                timestamp: string;
                textDescription?: string;
                temperature?: ObsVal;
                dewpoint?: ObsVal;
                relativeHumidity?: ObsVal;
                windDirection?: ObsVal;
                windSpeed?: ObsVal;
                windGust?: ObsVal;
                barometricPressure?: ObsVal;
                visibility?: ObsVal;
                heatIndex?: ObsVal;
                windChill?: ObsVal;
              };
            }>(
              `https://api.weather.gov/stations/${stationId}/observations/latest`,
              10000,
            );
            const op = obs?.properties;
            if (op) {
              const kmhToKt = (v: ObsVal) =>
                v?.value != null ? Math.round((v.value / 1.852) * 10) / 10 : null;
              observed = {
                station: stationId,
                time: op.timestamp,
                textDescription: op.textDescription ?? "",
                tempC: op.temperature?.value ?? null,
                dewPointC: op.dewpoint?.value ?? null,
                humidity:
                  op.relativeHumidity?.value != null
                    ? Math.round(op.relativeHumidity.value)
                    : null,
                windDir: op.windDirection?.value ?? null,
                windKt: kmhToKt(op.windSpeed),
                gustKt: kmhToKt(op.windGust),
                pressureHpa:
                  op.barometricPressure?.value != null
                    ? Math.round(op.barometricPressure.value / 100)
                    : null,
                visibilityKm:
                  op.visibility?.value != null
                    ? Math.round((op.visibility.value / 1000) * 10) / 10
                    : null,
                feelsLikeC:
                  op.heatIndex?.value ?? op.windChill?.value ?? null,
              };
            }
          }
          return {
            periods: fc?.properties.periods ?? [],
            hourlyByHour,
            observed,
          };
        })()
      : Promise.resolve(null);

  // Sunrise / sunset for the place's local date (MET Norway).
  const sunP = (async (): Promise<WeatherData["sun"]> => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: args.tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const part = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const dateStr = `${part("year")}-${part("month")}-${part("day")}`;
    const data = await fetchJsonRetry<{
      properties: {
        sunrise?: { time: string };
        sunset?: { time: string };
      };
    }>(
      `https://api.met.no/weatherapi/sunrise/3.0/sun?lat=${lat}&lon=${lon}&date=${dateStr}&offset=%2B00:00`,
      9000,
    );
    if (!data?.properties.sunrise?.time || !data?.properties.sunset?.time) {
      return null;
    }
    return {
      sunrise: data.properties.sunrise.time,
      sunset: data.properties.sunset.time,
    };
  })();

  const [met, alertsRaw, nws, sun] =
    await Promise.all([metP, alertsP, nwsP, sunP]);

  const series = met?.properties?.timeseries ?? [];
  const first = series[0];
  const symbolOf = (d: (typeof series)[number]["data"]) =>
    d.next_1_hours?.summary.symbol_code ??
    d.next_6_hours?.summary.symbol_code ??
    d.next_12_hours?.summary.symbol_code ??
    "clearsky_day";
  const precipOf = (d: (typeof series)[number]["data"]) =>
    d.next_1_hours?.details.precipitation_amount ??
    d.next_6_hours?.details.precipitation_amount ??
    null;
  const probOf = (d: (typeof series)[number]["data"]) =>
    d.next_1_hours?.details.probability_of_precipitation ??
    d.next_6_hours?.details.probability_of_precipitation ??
    null;
  const hourly = series.slice(0, 24).map((s) => {
    const nwsHour = nws?.hourlyByHour.get(
      new Date(s.time).toISOString().slice(0, 13),
    );
    return {
      time: s.time,
      tempC: s.data.instant.details.air_temperature ?? 0,
      symbol: symbolOf(s.data),
      precipMm: precipOf(s.data),
      precipProb: nwsHour?.precipProb ?? probOf(s.data),
      windMs: s.data.instant.details.wind_speed ?? null,
      windDir: s.data.instant.details.wind_from_direction ?? null,
      humidity:
        s.data.instant.details.relative_humidity ?? nwsHour?.humidity ?? null,
    };
  });
  const byDay = new Map<
    string,
    {
      min: number;
      max: number;
      symbol: string;
      precipMm: number;
      precipProb: number | null;
    }
  >();
  for (const s of series) {
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: args.tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(s.time));
    const t = s.data.instant.details.air_temperature;
    if (typeof t !== "number") continue;
    const amt = precipOf(s.data);
    const prob = probOf(s.data);
    const cur = byDay.get(day);
    if (!cur) {
      byDay.set(day, {
        min: t,
        max: t,
        symbol: symbolOf(s.data),
        precipMm: amt ?? 0,
        precipProb: prob,
      });
    } else {
      cur.min = Math.min(cur.min, t);
      cur.max = Math.max(cur.max, t);
      cur.precipMm += amt ?? 0;
      if (prob != null) {
        cur.precipProb =
          cur.precipProb == null ? prob : Math.max(cur.precipProb, prob);
      }
    }
  }
  if (nws) {
    for (const [hourKey, v] of nws.hourlyByHour) {
      if (v.precipProb == null) continue;
      const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: args.tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(`${hourKey}:00:00Z`));
      const cur = byDay.get(day);
      if (cur && cur.precipProb == null) cur.precipProb = v.precipProb;
      else if (cur && cur.precipProb != null) {
        cur.precipProb = Math.max(cur.precipProb, v.precipProb);
      }
    }
  }
  const daily = [...byDay.entries()].slice(0, 7).map(([date, v]) => ({
    date,
    minC: Math.round(v.min * 10) / 10,
    maxC: Math.round(v.max * 10) / 10,
    symbol: v.symbol,
    precipMm: Math.round(v.precipMm * 10) / 10,
    precipProb: v.precipProb,
  }));
  const periods: WeatherData["periods"] = (nws?.periods ?? [])
    .slice(0, 14)
    .map((p) => ({
      name: p.name,
      startTime: p.startTime,
      isDaytime: p.isDaytime,
      tempC:
        Math.round(
          (p.temperatureUnit === "F"
            ? ((p.temperature - 32) * 5) / 9
            : p.temperature) * 10,
        ) / 10,
      shortForecast: p.shortForecast,
      detailedForecast: p.detailedForecast,
      windSpeed: p.windSpeed,
      windDirection: p.windDirection,
      precipProb: p.probabilityOfPrecipitation?.value ?? null,
    }));
  const today = daily[0];
  const todayLabel = today
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: args.tz,
        weekday: "short",
        month: "short",
        day: "numeric",
      }).format(new Date(`${today.date}T12:00:00Z`))
    : null;

  return {
    ok: !!met,
    source:
      "MET Norway" +
      (args.countryCode === "US"
        ? " · NWS forecast, observations & alerts"
        : ""),
    current: first
      ? {
          tempC: first.data.instant.details.air_temperature ?? 0,
          symbol: symbolOf(first.data),
          windMs: first.data.instant.details.wind_speed ?? null,
          windDir: first.data.instant.details.wind_from_direction ?? null,
          gustMs: first.data.instant.details.wind_speed_of_gust ?? null,
          humidity: first.data.instant.details.relative_humidity ?? null,
          pressure:
            first.data.instant.details.air_pressure_at_sea_level ?? null,
          precipMm:
            first.data.next_1_hours?.details.precipitation_amount ?? null,
          precipProb:
            first.data.next_1_hours?.details.probability_of_precipitation ??
            null,
          feelsLikeC:
            first.data.instant.details.apparent_air_temperature ?? null,
          dewPointC:
            first.data.instant.details.dew_point_temperature ?? null,
          cloudPct: first.data.instant.details.cloud_area_fraction ?? null,
          uvIndex:
            first.data.instant.details.ultraviolet_index_clear_sky ?? null,
        }
      : null,
    observed: nws?.observed ?? null,
    sun,
    todayLabel,
    todayMinC: today?.minC ?? null,
    todayMaxC: today?.maxC ?? null,
    todaySymbol: today?.symbol ?? null,
    hourly,
    daily,
    periods,
    alerts: (alertsRaw?.features ?? []).map((f) => ({
      event: f.properties.event,
      severity: f.properties.severity ?? "",
      headline: f.properties.headline ?? f.properties.event,
      ends: f.properties.ends ?? f.properties.expires ?? null,
      onset: f.properties.onset ?? null,
      description: f.properties.description ?? "",
      instruction: f.properties.instruction ?? null,
      areaDesc: f.properties.areaDesc ?? "",
      senderName: f.properties.senderName ?? "",
    })),
  };
}

// ---------- sky ----------

async function computeSky(
  args: PlaceArgs,
): Promise<{ aircraft: AircraftData; sky: SkyData }> {
  const { lat, lon } = args;
  const now = Date.now();

  // adsb.lol sends no CORS headers, so this goes through the relay
  // chain after a direct attempt (fetchJsonSmart); the branch cache
  // (30 s fresh, 2 h last-good) keeps the sky populated between
  // successful fetches.
  const adsbP = fetchJsonSmartRetry<{
    ac?: {
      hex: string;
      flight?: string;
      t?: string;
      lat?: number;
      lon?: number;
      track?: number;
      alt_baro?: number | string;
      gs?: number;
    }[];
  }>(`https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/60`, 10000);

  const kpP = fetchJsonRetry<{ time_tag: string; Kp: number }[]>(
    "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json",
    12000,
  );

  const tlesP = loadTles();

  const [adsb, kpRaw, tles] = await Promise.all([adsbP, kpP, tlesP]);

  const acList = (adsb?.ac ?? [])
    .filter((a) => typeof a.lat === "number" && typeof a.lon === "number")
    .map((a) => ({
      hex: a.hex,
      callsign: (a.flight ?? "").trim() || a.hex.toUpperCase(),
      type: a.t ?? "",
      lat: a.lat as number,
      lon: a.lon as number,
      track: typeof a.track === "number" ? a.track : null,
      altFt: typeof a.alt_baro === "number" ? a.alt_baro : null,
      ground: a.alt_baro === "ground",
      speedKt: typeof a.gs === "number" ? Math.round(a.gs) : null,
    }))
    .slice(0, 120);

  const issTle = tles.find((t) => t.name === "ISS");
  const cssTle = tles.find((t) => t.name.startsWith("CSS"));
  const issPos = issTle ? propagate(issTle, new Date(now)) : null;
  const passes: SkyData["passes"] = [];
  for (const tle of [issTle, cssTle]) {
    if (!tle) continue;
    const p = nextPass(tle, lat, lon, now);
    if (p) passes.push(p);
  }
  const otherSats = tles
    .filter((t) => t !== issTle && t !== cssTle)
    .slice(0, 24);
  for (const tle of otherSats) {
    if (passes.length >= 6) break;
    const p = nextPass(tle, lat, lon, now);
    if (p && p.maxEl >= 25) passes.push(p);
  }
  passes.sort((a, b) => a.rise.localeCompare(b.rise));

  const kpLast = kpRaw?.[kpRaw.length - 1];

  return {
    aircraft: { ok: !!adsb, count: acList.length, list: acList },
    sky: {
      iss: issPos
        ? {
            lat: Math.round(issPos.lat * 100) / 100,
            lon: Math.round(issPos.lon * 100) / 100,
            altKm: Math.round(issPos.altKm),
            velocityKmh: Math.round(issPos.velocityKmh),
            distanceKm: Math.round(haversineKm(lat, lon, issPos.lat, issPos.lon)),
          }
        : null,
      passes: passes.slice(0, 6),
      kp: kpLast ? Math.round(kpLast.Kp * 10) / 10 : null,
    },
  };
}

// ---------- ground: airport + quakes ----------
//
// aviationweather.gov blocks browser CORS, so the port discovers
// airports from a bundled copy of AWC's own published station cache
// (assets/stations-index.json — every METAR station's ICAO id, name
// and coordinates) and reads the observation itself as raw METAR
// text from MET Norway's tafmetar service (CORS-open), with VATSIM's
// METAR service as backup. The decoded fields and the flight
// category are parsed/computed locally from the raw report.

type StationIndexRow = { i: string; n: string; a: number; o: number };

let stationIndexP: Promise<StationIndexRow[]> | null = null;
function loadStationIndex(): Promise<StationIndexRow[]> {
  if (!stationIndexP) {
    stationIndexP = (async () => {
      const data = await fetchJsonRetry<StationIndexRow[]>(
        "assets/stations-index.json",
        30000,
      );
      return data ?? [];
    })();
  }
  return stationIndexP;
}

type ParsedMetar = NonNullable<NonNullable<AirportData>["metar"]>;

function metarObsDate(raw: string): Date | null {
  const m = raw.match(/\b(\d{2})(\d{2})(\d{2})Z\b/);
  if (!m) return null;
  const day = Number(m[1]);
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  const now = new Date();
  let t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hh, mm);
  if (t > now.getTime() + 3600 * 1000) {
    t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, day, hh, mm);
  }
  return new Date(t);
}

function parseMetar(rawIn: string): ParsedMetar | null {
  const raw = rawIn.replace(/=\s*$/, "").trim();
  const when = metarObsDate(raw);
  if (!when) return null;
  const num = (s: string) => {
    const neg = s.startsWith("M");
    const v = Number(neg ? s.slice(1) : s);
    return Number.isFinite(v) ? (neg ? -v : v) : null;
  };
  const td = raw.match(/\b(M?\d{2})\/(M?\d{2})\b/);
  const wind = raw.match(/\b(\d{3}|VRB)(\d{2,3})(?:G\d{2,3})?KT\b/);
  // Visibility: statute miles (whole, fraction, mixed, "less than"
  // M-prefix, P6SM) or a 4-digit metres group (incl. CAVOK = 9999).
  let visib: string | null = null;
  let visSm: number | null = null;
  const cavok = /\bCAVOK\b/.test(raw);
  const vm =
    raw.match(/\b(\d+)\s(\d+)\/(\d+)SM\b/) ??
    raw.match(/\bM?(\d+)\/(\d+)SM\b/) ??
    raw.match(/\b(\d+)SM\b/);
  if (cavok) {
    visib = "10";
    visSm = 10;
  } else if (vm) {
    if (vm.length === 4) {
      visSm = Number(vm[1]) + Number(vm[2]) / Number(vm[3]);
    } else if (vm.length === 3) {
      visSm = Number(vm[1]) / Number(vm[2]);
    } else {
      visSm = Number(vm[1]);
    }
    visib = String(Math.round(visSm * 100) / 100);
  } else if (/\bP6SM\b/.test(raw)) {
    visib = "6+";
    visSm = 6;
  } else {
    const mm = raw.match(/\s(\d{4})(?:NDV)?[\s=]/) ?? raw.match(/\s(\d{4})$/);
    if (mm) {
      const metres = Number(mm[1]);
      visSm = Math.round((metres / 1609.34) * 10) / 10;
      visib = metres >= 9999 ? "10" : String(visSm);
    }
  }
  // Cloud layers: cover = the lowest ceiling code (BKN/OVC/VV) when
  // one exists, else the first layer, else CLR/SKC. Ceiling (ft) is
  // the lowest BKN/OVC/VV base.
  const layers = [...raw.matchAll(/\b(FEW|SCT|BKN|OVC|VV)(\d{3})/g)].map(
    (g) => ({ code: g[1] as string, ft: Number(g[2]) * 100 }),
  );
  const ceilingLayers = layers.filter(
    (l) => l.code === "BKN" || l.code === "OVC" || l.code === "VV",
  );
  const ceilingFt =
    ceilingLayers.length > 0
      ? Math.min(...ceilingLayers.map((l) => l.ft))
      : null;
  const cover =
    ceilingLayers.length > 0
      ? (ceilingLayers.reduce((a, b) => (a.ft <= b.ft ? a : b)).code as string)
      : layers.length > 0
        ? (layers[0]?.code as string)
        : "CLR";
  // Flight category (FAA thresholds on visibility + ceiling).
  let fltCat: string | null = null;
  if (visSm != null || ceilingFt != null) {
    const v = visSm ?? Infinity;
    const c = ceilingFt ?? Infinity;
    fltCat =
      v < 1 || c < 500
        ? "LIFR"
        : v < 3 || c < 1000
          ? "IFR"
          : v <= 5 || c <= 3000
            ? "MVFR"
            : "VFR";
  }
  return {
    raw,
    obsTime: when.toISOString(),
    tempC: td ? num(td[1] as string) : null,
    dewpC: td ? num(td[2] as string) : null,
    windDir: wind && wind[1] !== "VRB" ? Number(wind[1]) : null,
    windKt: wind ? Number(wind[2]) : null,
    visib,
    cover,
    fltCat,
  };
}

async function fetchTextRetry(url: string, timeoutMs: number): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const text = await fetchText(url, timeoutMs);
    if (text !== null) return text;
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  return null;
}

async function fetchMetar(icao: string): Promise<ParsedMetar | null> {
  // MET Norway's tafmetar text (several recent reports, oldest
  // first — the last line is the newest) and VATSIM's single latest
  // report race; whichever report is newest wins.
  const [metText, vatsimText] = await Promise.all([
    fetchTextRetry(
      `https://api.met.no/weatherapi/tafmetar/1.0/metar.txt?icao=${icao}`,
      15000,
    ),
    fetchTextRetry(`https://metar.vatsim.net/${icao}`, 15000),
  ]);
  const candidates: ParsedMetar[] = [];
  if (metText) {
    for (const line of metText.split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith(icao)) {
        const p = parseMetar(t);
        if (p) candidates.push(p);
      }
    }
  }
  if (vatsimText) {
    const t = vatsimText.trim().split(/\r?\n/)[0] ?? "";
    if (t.startsWith(icao)) {
      const p = parseMetar(t);
      if (p) candidates.push(p);
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.obsTime.localeCompare(a.obsTime));
  return candidates[0] as ParsedMetar;
}

async function computeGround(
  args: PlaceArgs,
): Promise<{ airport: AirportData; quakes: QuakeData }> {
  const { lat, lon } = args;

  const quakesP = fetchJsonRetry<{
    features?: {
      properties: {
        mag: number | null;
        place: string;
        time: number;
        url: string;
      };
      geometry: { coordinates: [number, number, number] };
    }[];
  }>(
    `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&latitude=${lat}&longitude=${lon}&maxradiuskm=500&orderby=time&minmagnitude=1&limit=8`,
    12000,
  );

  const [index, quakesRaw] = await Promise.all([loadStationIndex(), quakesP]);

  // Airport: curated ICAO for tab cities, else the nearest METAR
  // station inside the server's search box (lat ±0.45°, lon ±0.6°),
  // widening to the nearest station overall when the box is empty.
  type Row = { icaoId: string; site: string; lat: number; lon: number };
  const toRow = (r: StationIndexRow): Row => ({
    icaoId: r.i,
    site: r.n,
    lat: r.a,
    lon: r.o,
  });
  let chosen: Row | undefined;
  if (args.airportIcao) {
    const hit = index.find((r) => r.i === args.airportIcao);
    if (hit) chosen = toRow(hit);
  }
  if (!chosen) {
    const inBox = index.filter(
      (r) => Math.abs(r.a - lat) <= 0.45 && Math.abs(r.o - lon) <= 0.6,
    );
    const pool = inBox.length > 0 ? inBox : index;
    const nearest = pool
      .map((r) => ({ r, d: haversineKm(lat, lon, r.a, r.o) }))
      .sort((a, b) => a.d - b.d)[0];
    if (nearest) chosen = toRow(nearest.r);
    // A picked place in the middle of nowhere can have its nearest
    // METAR station hundreds of km away; the server's bbox search
    // would have found nothing there, so cap the widening.
    if (chosen && inBox.length === 0) {
      if (haversineKm(lat, lon, chosen.lat, chosen.lon) > 150) {
        chosen = undefined;
      }
    }
  }

  let airport: AirportData = null;
  if (chosen) {
    const metar = await fetchMetar(chosen.icaoId);
    airport = {
      icao: chosen.icaoId,
      name: chosen.site ?? chosen.icaoId,
      distanceKm: Math.round(haversineKm(lat, lon, chosen.lat, chosen.lon)),
      lat: chosen.lat,
      lon: chosen.lon,
      metar,
    };
  }

  return {
    airport,
    quakes: (quakesRaw?.features ?? []).map((f) => ({
      mag: f.properties.mag,
      place: f.properties.place,
      time: new Date(f.properties.time).toISOString(),
      url: f.properties.url,
      distanceKm: Math.round(
        haversineKm(lat, lon, f.geometry.coordinates[1], f.geometry.coordinates[0]),
      ),
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
    })),
  };
}

// ---------- branch cache wrapper ----------
//
// Fresh-cache + last-good wrapper for the branch-group actions. A
// fresh entry (younger than freshMs) answers instantly — no upstream
// hops at all. Past freshMs the group recomputes; if the recompute
// comes back unusable (its key feed dropped) the last good payload
// is served instead of an empty panel, with its original fetchedAt
// so the UI shows the data's true age. (The server's wrapper, with
// localStorage standing in for its database cache.)
async function cachedGroup<T extends { fetchedAt: string }>(
  key: string,
  freshMs: number,
  staleMs: number,
  usable: (v: T) => boolean,
  compute: () => Promise<T>,
): Promise<T> {
  const raw = cacheGet(key, staleMs);
  let stale: T | null = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as T;
      if (typeof parsed.fetchedAt === "string") stale = parsed;
    } catch {
      stale = null;
    }
  }
  if (stale && Date.now() - new Date(stale.fetchedAt).getTime() < freshMs) {
    return stale;
  }
  const computed = await compute();
  if (usable(computed)) {
    cachePut(key, JSON.stringify(computed));
    return computed;
  }
  return stale ?? computed;
}

// ---------- the dial ----------

async function computeStations(args: {
  lat: number;
  lon: number;
  city: string;
  region: string;
  countryCode: string;
  callsigns: string[];
}): Promise<StationsResp> {
  type StationsResult = StationsResp;
  const cacheKey = `stations:v16:${args.lat.toFixed(2)},${args.lon.toFixed(2)}`;
  const cachedRaw = cacheGet(cacheKey, 30 * 60 * 1000);
  if (cachedRaw) {
    try {
      return JSON.parse(cachedRaw) as StationsResult;
    } catch {
      /* fall through to a fresh build */
    }
  }

  const known = args.callsigns.map((cs) => cs.toUpperCase());
  const knownIndex = (cs: string | null): number =>
    cs ? known.indexOf(cs.toUpperCase()) : -1;
  const cityUpper = args.city.toUpperCase();
  const tokenIn = (hay: string, token: string) =>
    new RegExp(`(^|[^A-Z0-9])${token}([^A-Z0-9]|$)`, "i").test(hay);

  const merged = new Map<string, MergedStation>();
  const mountOwners = new Map<string, string>();
  let rawCount = 0;
  const addStation = (s: {
    name: string;
    callsign: string | null;
    freq: string | null;
    streams: string[];
    source: string;
    homepage: string | null;
    favicon: string | null;
    bitrate: number | null;
    tags: string | null;
    lat: number | null;
    lon: number | null;
    priority: number;
    preferName?: boolean;
  }) => {
    rawCount++;
    const csIdx = knownIndex(s.callsign);
    const selfNamed =
      s.callsign !== null &&
      /^[KW][A-Z]{2,3}$/.test(s.callsign) &&
      s.name.toUpperCase().includes(s.callsign);
    const hd = s.name.toUpperCase().match(/HD[23]/)?.[0] ?? "";
    let key =
      csIdx >= 0
        ? `CS:${known[csIdx]}`
        : selfNamed
          ? `CS:${s.callsign}`
          : `NM:${normalizeName(s.name)}`;
    if (hd) key += `:${hd}`;
    const mounts = s.streams
      .map(streamMountKey)
      .filter((m): m is string => m !== null);
    for (const m of mounts) {
      const ownerKey = mountOwners.get(m);
      if (!ownerKey || ownerKey === key) continue;
      const owner = merged.get(ownerKey);
      if (!owner) continue;
      const conflict =
        owner.callsign !== null &&
        s.callsign !== null &&
        owner.callsign.toUpperCase() !== s.callsign.toUpperCase() &&
        knownIndex(owner.callsign) >= 0 &&
        knownIndex(s.callsign) >= 0;
      if (!conflict) {
        key = ownerKey;
        break;
      }
    }
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        name: s.name,
        callsign: s.callsign,
        freq: s.freq,
        streams: [...s.streams],
        sources: [s.source],
        homepage: s.homepage,
        favicon: s.favicon,
        bitrate: s.bitrate,
        tags: s.tags,
        lat: s.lat,
        lon: s.lon,
        priority: s.priority,
      });
      for (const m of mounts) {
        if (!mountOwners.has(m)) mountOwners.set(m, key);
      }
      return;
    }
    existing.streams.push(...s.streams);
    if (!existing.sources.includes(s.source)) existing.sources.push(s.source);
    existing.homepage ??= s.homepage;
    existing.favicon ??= s.favicon;
    existing.bitrate ??= s.bitrate;
    existing.tags ??= s.tags;
    existing.lat ??= s.lat;
    existing.lon ??= s.lon;
    existing.freq ??= s.freq;
    existing.priority = Math.min(existing.priority, s.priority);
    if (!existing.callsign && s.callsign) existing.callsign = s.callsign;
    const cs = (existing.callsign ?? s.callsign ?? "").toUpperCase();
    const nameScore = (n: string) =>
      (cs && n.toUpperCase().includes(cs) ? 2 : 0) + (freqOf(n) ? 1 : 0);
    if (nameScore(s.name) > nameScore(existing.name)) {
      existing.name = s.name;
    }
    if (s.preferName) {
      existing.name = s.name;
      if (s.homepage) existing.homepage = s.homepage;
      if (s.tags) existing.tags = s.tags;
    }
    for (const m of mounts) {
      if (!mountOwners.has(m)) mountOwners.set(m, key);
    }
  };

  // --- TuneIn: search every known callsign plus the city itself.
  // (Transport note: OPML has no CORS headers, so these go through
  // the relay chain via fetchTextSmart; relevance filtering is the
  // server's, unchanged.)
  type TuneInHit = {
    text: string;
    subtext: string;
    guideId: string;
    image: string | null;
    callsign: string | null;
    priority: number;
  };
  const tuneInQueries: { q: string; callsign: string | null }[] = [
    ...args.callsigns
      .slice(0, 16)
      .map((cs) => ({ q: cs, callsign: cs.toUpperCase() })),
    { q: args.city, callsign: null },
    ...(args.region
      ? [{ q: `${args.city} ${args.region}`, callsign: null }]
      : []),
  ];
  // A soft deadline on the search phase: TuneIn comes through
  // relays in this port, and a bad relay day must not hold the
  // whole dial hostage — Radio Browser's half still builds, and
  // the anti-flicker union below refills known stations.
  const searchDeadline = Date.now() + 50_000;
  const tuneInXml = await mapLimit(tuneInQueries, 4, async (t) => {
    if (Date.now() > searchDeadline) return null;
    const url = `https://opml.radiotime.com/Search.ashx?query=${encodeURIComponent(t.q)}`;
    return (await fetchTextSmart(url, 10000)) ?? (await fetchTextSmart(url, 10000));
  });
  const tuneInHits: TuneInHit[] = [];
  const seenGuide = new Set<string>();
  tuneInQueries.forEach((t, qi) => {
    const xml = tuneInXml[qi];
    if (!xml) return;
    const entries = parseOpmlAudio(xml).filter(
      (e) => e.guideId.startsWith("s") && e.streamType !== "download",
    );
    entries.forEach((e, ei) => {
      if (seenGuide.has(e.guideId)) return;
      const textU = e.text.toUpperCase();
      const hay = `${e.text} ${e.subtext}`.toUpperCase();
      let callsign: string | null = null;
      let priority = 900;
      if (t.callsign && tokenIn(textU, t.callsign)) {
        callsign = t.callsign;
        priority = Math.max(knownIndex(t.callsign), 0);
      } else if (hay.includes(cityUpper)) {
        const extracted = callsignOf(e.text);
        callsign =
          extracted !== null && knownIndex(extracted) >= 0
            ? extracted
            : ei === 0
              ? (t.callsign ?? extracted)
              : extracted;
        priority =
          t.callsign !== null
            ? Math.max(knownIndex(t.callsign), 0) + 0.5
            : 800;
      } else {
        return;
      }
      seenGuide.add(e.guideId);
      tuneInHits.push({ ...e, callsign, priority });
    });
  });
  tuneInHits.sort((a, b) => a.priority - b.priority);
  const resolveDeadline = Date.now() + 40_000;
  const resolved = await mapLimit(tuneInHits.slice(0, 56), 6, async (h) => {
    if (Date.now() > resolveDeadline) return { h, streams: [] as string[] };
    const streams = await resolveTuneInStreams(h.guideId);
    return { h, streams };
  });
  for (const { h, streams } of resolved) {
    addStation({
      name: h.text,
      callsign: h.callsign,
      freq: freqOf(h.text),
      streams,
      source: "TuneIn",
      homepage: null,
      favicon: h.image,
      bitrate: null,
      tags: h.subtext || null,
      lat: null,
      lon: null,
      priority: h.priority,
    });
  }

  // --- Radio Browser: region + city-name + city-tag + every
  // callsign (direct, CORS-open; de1 → de2 failover + retry).
  type RbStation = {
    name: string;
    url?: string;
    url_resolved: string;
    homepage?: string;
    favicon?: string;
    tags?: string;
    bitrate?: number;
    votes?: number;
    countrycode?: string;
    geo_lat?: number | null;
    geo_long?: number | null;
  };
  const rbQueries: string[] = [];
  if (args.region) {
    rbQueries.push(
      `state=${encodeURIComponent(args.region)}&hidebroken=true&order=votes&reverse=true&limit=400`,
    );
  }
  rbQueries.push(
    `name=${encodeURIComponent(args.city)}&hidebroken=true&order=votes&reverse=true&limit=100`,
  );
  rbQueries.push(
    `tag=${encodeURIComponent(args.city.toLowerCase())}&hidebroken=true&order=votes&reverse=true&limit=100`,
  );
  for (const cs of args.callsigns.slice(0, 16)) {
    rbQueries.push(`name=${encodeURIComponent(cs)}&hidebroken=true&limit=10`);
  }
  const rbResults = await mapLimit(rbQueries, 6, async (q) => {
    for (const host of ["de1", "de2", "de1"]) {
      const r = await fetchJson<RbStation[]>(
        `https://${host}.api.radio-browser.info/json/stations/search?${q}`,
        12000,
      );
      if (r) return r;
    }
    return null;
  });
  const pinCounts = new Map<string, number>();
  for (const list of rbResults) {
    for (const s of list ?? []) {
      if (typeof s.geo_lat === "number" && typeof s.geo_long === "number") {
        const pk = `${s.geo_lat.toFixed(3)},${s.geo_long.toFixed(3)}`;
        pinCounts.set(pk, (pinCounts.get(pk) ?? 0) + 1);
      }
    }
  }
  for (const list of rbResults) {
    for (const s of list ?? []) {
      if (!s.url_resolved && !s.url) continue;
      const hasGeo =
        typeof s.geo_lat === "number" && typeof s.geo_long === "number";
      const hay = `${s.name} ${s.tags ?? ""}`.toUpperCase();
      const distKm = hasGeo
        ? haversineKm(args.lat, args.lon, s.geo_lat as number, s.geo_long as number)
        : null;
      const pinKey = hasGeo
        ? `${(s.geo_lat as number).toFixed(3)},${(s.geo_long as number).toFixed(3)}`
        : "";
      const geoTrusted =
        hasGeo &&
        (pinCounts.get(pinKey) ?? 0) < 4 &&
        distKm !== null &&
        distKm >= 0.25 &&
        distKm <= 100;
      const callsign = callsignOf(s.name);
      const csIdx = knownIndex(callsign);
      const cityMatch = hay.includes(cityUpper);
      const countryOk =
        !args.countryCode ||
        !s.countrycode ||
        s.countrycode.toUpperCase() === args.countryCode;
      const nearRaw = geoTrusted && distKm !== null && distKm <= 80;
      const tagsLower = (s.tags ?? "").toLowerCase();
      const tagStateConflict =
        args.countryCode === "US" &&
        tagsLower.length > 0 &&
        !tagsLower.includes(args.region.toLowerCase()) &&
        US_STATE_NAMES.some(
          (st) =>
            st !== args.region.toLowerCase() &&
            new RegExp(`(^|[^a-z])${st}([^a-z]|$)`).test(tagsLower),
        );
      const keep =
        csIdx >= 0 ||
        ((cityMatch || nearRaw) &&
          (countryOk || nearRaw) &&
          !(tagStateConflict && !nearRaw));
      if (!keep) continue;
      addStation({
        name: s.name,
        callsign,
        freq: freqOf(s.name),
        streams: [s.url_resolved, s.url ?? ""].filter(Boolean),
        source: "Radio Browser",
        homepage: s.homepage || null,
        favicon: s.favicon || null,
        bitrate:
          typeof s.bitrate === "number" && s.bitrate > 0 ? s.bitrate : null,
        tags: s.tags || null,
        lat: geoTrusted ? (s.geo_lat as number) : null,
        lon: geoTrusted ? (s.geo_long as number) : null,
        priority: csIdx >= 0 ? csIdx : nearRaw ? 700 : 750,
      });
    }
  }

  // --- Direct-source stations (El Paso): KPRR via iHeart's index,
  // KINT-FM/KHRO via Entravision's StreamTheWorld mount, KSVE via
  // TUDN's StreamGuys HLS — health-checked before they earn a slot,
  // exactly as on the server.
  const nearElPaso =
    haversineKm(args.lat, args.lon, 31.7619, -106.485) <= 80 ||
    (args.city.trim().toLowerCase() === "el paso" &&
      args.countryCode === "US") ||
    knownIndex("KPRR") >= 0;
  if (nearElPaso) {
    const prio = (cs: string) => {
      const i = knownIndex(cs);
      return i >= 0 ? i : 800;
    };
    await Promise.all([
      (async () => {
        const st = await resolveIHeartStation(3196);
        if (!st) return;
        const answers = await mapLimit(st.streams, 4, (u) =>
          streamAnswers(u, 8000),
        );
        if (!answers.some(Boolean)) return;
        addStation({
          name: st.name,
          callsign: st.callsign,
          freq: st.freq || null,
          streams: st.streams,
          source: "iHeart",
          homepage: st.homepage,
          favicon: st.favicon,
          bitrate: null,
          tags: st.description,
          lat: null,
          lon: null,
          priority: prio("KPRR"),
          preferName: true,
        });
      })(),
      (async () => {
        const stream =
          "https://playerservices.streamtheworld.com/api/livestream-redirect/KINTFMAAC.aac";
        const homepage = "https://elboton.com/radio/la-suavecita-93-9/";
        const ok = await streamAnswers(stream, 8000);
        const kintEntry = merged.get("CS:KINT");
        const streams = ok
          ? [stream]
          : kintEntry
            ? [...kintEntry.streams]
            : [];
        if (streams.length === 0) return;
        addStation({
          name: "KINT-FM 93.9 La Suavecita",
          callsign: "KINT",
          freq: "93.9 FM",
          streams,
          source: "Entravision",
          homepage,
          favicon: null,
          bitrate: null,
          tags: "La Suavecita · Spanish adult hits",
          lat: null,
          lon: null,
          priority: prio("KINT"),
          preferName: true,
        });
        addStation({
          name: "KHRO 1150 AM — La Suavecita",
          callsign: "KHRO",
          freq: "1150 AM",
          streams,
          source: "Entravision",
          homepage,
          favicon: null,
          bitrate: null,
          tags: "Simulcast of KINT-FM 93.9 La Suavecita",
          lat: null,
          lon: null,
          priority: prio("KHRO"),
          preferName: true,
        });
      })(),
      (async () => {
        const stream = "https://tu.streamguys1.com/tudnradio/playlist.m3u8";
        if (!(await streamAnswers(stream, 8000))) return;
        addStation({
          name: "KSVE 1650 AM — TUDN Radio El Paso",
          callsign: "KSVE",
          freq: "1650 AM",
          streams: [stream],
          source: "TUDN",
          homepage: "https://www.tudn.com/TUDN-radio",
          favicon: null,
          bitrate: null,
          tags: "TUDN Radio · Spanish-language sports",
          lat: null,
          lon: null,
          priority: prio("KSVE"),
          preferName: true,
        });
      })(),
    ]);
  }

  // --- Direct-source stations (Minneapolis): KQRS via Cumulus's
  // StreamTheWorld mounts, WCCO via Audacy's AmperWave endpoint.
  // TuneIn geo-tags KQRS — its resolution is relayed from non-US
  // egress, so TuneIn answers "Not available in your country" with
  // no stream even for a US listener — and TuneIn carries no
  // Audacy streams at all, so WCCO resolves to nothing there.
  // Both stations are therefore routed around TuneIn, the same
  // pattern as KPRR via iHeart in El Paso. Health-checked before
  // they earn a slot, exactly like the El Paso routes.
  const nearMinneapolis =
    haversineKm(args.lat, args.lon, 44.9778, -93.265) <= 80 ||
    (args.city.trim().toLowerCase() === "minneapolis" &&
      args.countryCode === "US") ||
    knownIndex("KQRS") >= 0;
  if (nearMinneapolis) {
    const prio = (cs: string) => {
      const i = knownIndex(cs);
      return i >= 0 ? i : 800;
    };
    await Promise.all([
      (async () => {
        const streams = [
          "https://playerservices.streamtheworld.com/api/livestream-redirect/KQRSFMAAC_SC",
          "https://playerservices.streamtheworld.com/api/livestream-redirect/KQRSFM_SC",
          "https://playerservices.streamtheworld.com/api/livestream-redirect/KQRSFM.mp3",
        ];
        const answers = await mapLimit(streams, 3, (u) =>
          streamAnswers(u, 8000),
        );
        const live = streams.filter((_, i) => answers[i]);
        if (live.length === 0) return;
        addStation({
          name: "92 KQRS",
          callsign: "KQRS",
          freq: "92.5 FM",
          streams: live,
          source: "Cumulus",
          homepage: "https://www.92kqrs.com/",
          favicon: null,
          bitrate: null,
          tags: "Classic Rock",
          lat: null,
          lon: null,
          priority: prio("KQRS"),
          preferName: true,
        });
      })(),
      (async () => {
        const stream =
          "https://live.amperwave.net/direct/audacy-wccoamaac-imc";
        if (!(await streamAnswers(stream, 8000))) return;
        addStation({
          name: "830 WCCO",
          callsign: "WCCO",
          freq: "830 AM",
          streams: [stream],
          source: "Audacy",
          homepage: "https://www.audacy.com/wccoradio",
          favicon: null,
          bitrate: null,
          tags: "News Talk",
          lat: null,
          lon: null,
          priority: prio("WCCO"),
          preferName: true,
        });
      })(),
    ]);
  }

  // --- Direct-source stations (sweep routes): the same TuneIn
  // failure shape found in the other tab cities — a major station
  // whose TuneIn entry resolves to zero streams because the owner
  // network (Audacy / Cumulus) does not feed TuneIn a playable
  // resolution. Each route below was verified live at fix time
  // (HTTP 200 + audio content-type / ADTS frames) and is
  // health-checked again here before it earns a slot, exactly like
  // the El Paso and Minneapolis routes.
  const stw = (mount: string) =>
    `https://playerservices.streamtheworld.com/api/livestream-redirect/${mount}`;
  const amp = (mount: string) => `https://live.amperwave.net/direct/${mount}`;
  const directRoutes: {
    callsign: string;
    name: string;
    freq: string;
    source: string;
    homepage: string | null;
    tags: string | null;
    streams: string[];
    lat: number;
    lon: number;
    city: string;
  }[] = [
    {
      callsign: "KRLD",
      name: "NewsRadio 1080 KRLD",
      freq: "1080 AM",
      source: "Audacy",
      homepage: "https://www.audacy.com/krld",
      tags: "News Talk",
      streams: [amp("audacy-krldamaac-imc")],
      lat: 32.7767,
      lon: -96.797,
      city: "dallas",
    },
    {
      callsign: "WBAP",
      name: "WBAP 820 AM",
      freq: "820 AM",
      source: "Cumulus",
      homepage: "https://www.wbap.com/",
      tags: "News Talk",
      streams: [stw("WBAPAMAAC_SC"), stw("WBAPAM_SC"), stw("WBAPAM.mp3")],
      lat: 32.7767,
      lon: -96.797,
      city: "dallas",
    },
    {
      callsign: "KLIF",
      name: "KLIF 570 AM",
      freq: "570 AM",
      source: "Cumulus",
      homepage: "https://www.klif.com/",
      tags: "News Talk",
      streams: [stw("KLIFAMAAC_SC"), stw("KLIFAM_SC"), stw("KLIFAM.mp3")],
      lat: 32.7767,
      lon: -96.797,
      city: "dallas",
    },
    {
      callsign: "KLOS",
      name: "95.5 KLOS",
      freq: "95.5 FM",
      source: "Cumulus",
      homepage: "https://www.955klos.com/",
      tags: "Classic Rock",
      streams: [stw("KLOSFMAAC_SC"), stw("KLOSFM_SC"), stw("KLOSFM.mp3")],
      lat: 34.0522,
      lon: -118.2437,
      city: "los angeles",
    },
    {
      callsign: "WKQX",
      name: "101 WKQX",
      freq: "101.1 FM",
      source: "Cumulus",
      homepage: "https://www.101wkqx.com/",
      tags: "Alternative Rock",
      streams: [stw("WKQXFMAAC_SC"), stw("WKQXFM_SC"), stw("WKQXFM.mp3")],
      lat: 41.8781,
      lon: -87.6298,
      city: "chicago",
    },
    {
      callsign: "WFAN",
      name: "WFAN 66 AM / 101.9 FM",
      freq: "660 AM",
      source: "Audacy",
      homepage: "https://www.audacy.com/wfan",
      tags: "Sports Talk",
      streams: [amp("audacy-wfanamaac-imc")],
      lat: 40.7128,
      lon: -74.006,
      city: "new york",
    },
    {
      callsign: "WCBS",
      name: "WCBS-FM 101.1",
      freq: "101.1 FM",
      source: "Audacy",
      homepage: "https://www.audacy.com/wcbsfm",
      tags: "Classic Hits",
      streams: [amp("audacy-wcbsfmaac-imc")],
      lat: 40.7128,
      lon: -74.006,
      city: "new york",
    },
  ];
  const activeRoutes = directRoutes.filter(
    (r) =>
      haversineKm(args.lat, args.lon, r.lat, r.lon) <= 80 ||
      (args.city.trim().toLowerCase() === r.city &&
        args.countryCode === "US") ||
      knownIndex(r.callsign) >= 0,
  );
  if (activeRoutes.length > 0) {
    await Promise.all(
      activeRoutes.map(async (r) => {
        // Streams probed one at a time per route: a burst of
        // simultaneous stream probes can starve each other on a
        // slow connection and fail a healthy station's check.
        const answers: boolean[] = [];
        for (const u of r.streams) {
          answers.push(await streamAnswers(u, 8000));
        }
        const live = r.streams.filter((_, i) => answers[i]);
        if (live.length === 0) return;
        const idx = knownIndex(r.callsign);
        addStation({
          name: r.name,
          callsign: r.callsign,
          freq: r.freq,
          streams: live,
          source: r.source,
          homepage: r.homepage,
          favicon: null,
          bitrate: null,
          tags: r.tags,
          lat: null,
          lon: null,
          priority: idx >= 0 ? idx : 800,
          preferName: true,
        });
      }),
    );
  }

  const stations = [...merged.values()]
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        b.sources.length - a.sources.length ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 60)
    .map((s) => ({
      name: (() => {
        const clean = s.name
          .replace(/\s*-\s*Not Supported\s*$/i, "")
          .trim();
        return s.callsign && !clean.toUpperCase().includes(s.callsign)
          ? `${s.callsign} — ${clean}`
          : clean;
      })(),
      callsign: s.callsign,
      freq: s.freq ?? freqOf(s.name),
      streams: (() => {
        // AmperWave "direct" endpoints mint a fresh session for the
        // listener at play time; session-bearing edge URLs resolved
        // through TuneIn were minted for the resolver's IP/geo and
        // can be refused or expire before the listener presses play.
        // Promote any direct endpoint BEFORE orderVariants' 6-slot
        // cut, or a session-heavy TuneIn resolution crowds it out.
        const direct = s.streams.filter((u) =>
          /live\.amperwave\.net\/direct\//i.test(u),
        );
        const ordered = orderVariants(s.streams);
        if (direct.length === 0) return ordered;
        const promoted = orderVariants(direct);
        return [
          ...promoted,
          ...ordered.filter((u) => !promoted.includes(u)),
        ].slice(0, 6);
      })(),
      sources: s.sources,
      homepage: s.homepage,
      favicon: s.favicon,
      bitrate: s.bitrate,
      tags: (() => {
        // Geo guard: "Not available in your country" is TuneIn's
        // restriction metadata for ITS OWN resolution path (which,
        // relayed from non-US egress, geo-tags even US listeners).
        // When the merged entry carries a playable stream from a
        // direct route or Radio Browser, the label is false for the
        // listener and must not render.
        if (!s.tags || s.streams.length === 0) return s.tags;
        if (!/not available in your country/i.test(s.tags)) return s.tags;
        const scrubbed = s.tags
          .replace(/not available in your country/gi, "")
          .replace(/,\s*,/g, ",")
          .replace(/^[,\s·|/-]+|[,\s·|/-]+$/g, "")
          .trim();
        return scrubbed || null;
      })(),
      lat: s.lat,
      lon: s.lon,
    }));

  // Anti-flicker union with the last good catalog (known callsigns
  // only), exactly as on the server.
  const prevRaw = cacheGet(cacheKey, 7 * 24 * 3600 * 1000);
  if (prevRaw) {
    try {
      const prev = JSON.parse(prevRaw) as StationsResult;
      const hdOf = (name: string) =>
        name.toUpperCase().match(/HD[23]/)?.[0] ?? "";
      const present = new Set(
        stations.map((s) => `${s.callsign ?? ""}|${hdOf(s.name)}`),
      );
      let recovered = 0;
      for (const ps of prev.stations) {
        if (!ps.callsign || knownIndex(ps.callsign) < 0) continue;
        if (!Array.isArray(ps.streams)) continue;
        const pk = `${ps.callsign}|${hdOf(ps.name)}`;
        if (present.has(pk)) continue;
        present.add(pk);
        stations.push(ps);
        recovered++;
      }
      if (recovered > 0) {
        const orderOf = (s: StationsResult["stations"][number]) => {
          const i = knownIndex(s.callsign);
          return i < 0 ? 1000 : i + (hdOf(s.name) ? 0.5 : 0);
        };
        stations.sort((a, b) => orderOf(a) - orderOf(b));
      }
    } catch {
      /* a malformed previous entry must not break the dial */
    }
  }

  const result: StationsResult = {
    stations,
    checkedAt: new Date().toISOString(),
    candidates: rawCount,
  };
  if (stations.length > 0) {
    cachePut(cacheKey, JSON.stringify(result));
  }
  return result;
}

// ---------- actions (the client's api surface) ----------

export const api = {
  async getWeather(args: PlaceArgs): Promise<WeatherResp> {
    const key = `wx3:${args.lat.toFixed(2)},${args.lon.toFixed(2)}:${args.tz}:${args.countryCode}`;
    return cachedGroup(
      key,
      120_000,
      12 * 3600 * 1000,
      (v) => v.weather.ok,
      async () => ({
        fetchedAt: new Date().toISOString(),
        weather: await computeWeather(args),
      }),
    );
  },

  async getSky(args: PlaceArgs): Promise<SkyResp> {
    const key = `sky3:${args.lat.toFixed(2)},${args.lon.toFixed(2)}`;
    return cachedGroup(
      key,
      30_000,
      2 * 3600 * 1000,
      (v) => v.aircraft.ok || v.sky.iss != null,
      async () => ({
        fetchedAt: new Date().toISOString(),
        ...(await computeSky(args)),
      }),
    );
  },

  async getGround(args: PlaceArgs): Promise<GroundResp> {
    // Dedicated cache handling (the server's gnd4 fix): an
    // airport-less recompute never displaces a cached airport.
    const key = `gnd4:${args.lat.toFixed(2)},${args.lon.toFixed(2)}:${args.airportIcao}`;
    const raw = cacheGet(key, 12 * 3600 * 1000);
    let stale: GroundResp | null = null;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as GroundResp;
        if (typeof parsed.fetchedAt === "string") stale = parsed;
      } catch {
        stale = null;
      }
    }
    if (stale && Date.now() - new Date(stale.fetchedAt).getTime() < 120_000) {
      return stale;
    }
    const computed: GroundResp = {
      fetchedAt: new Date().toISOString(),
      ...(await computeGround(args)),
    };
    if (computed.airport == null && stale?.airport) {
      const mergedResp: GroundResp = { ...computed, airport: stale.airport };
      cachePut(key, JSON.stringify(mergedResp));
      return mergedResp;
    }
    if (computed.airport != null || computed.quakes.length > 0) {
      cachePut(key, JSON.stringify(computed));
      return computed;
    }
    return stale ?? computed;
  },

  async getStations(args: {
    lat: number;
    lon: number;
    tz: string;
    countryCode: string;
    airportIcao: string;
    city: string;
    region: string;
    callsigns: string[];
  }): Promise<StationsResp> {
    return computeStations(args);
  },

  async searchPlaces(args: { query: string }): Promise<SearchResp> {
    const om = await fetchJson<{
      results?: {
        name: string;
        latitude: number;
        longitude: number;
        country?: string;
        country_code?: string;
        admin1?: string;
        timezone?: string;
      }[];
    }>(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(args.query)}&count=6&language=en&format=json`,
      12000,
    );
    const results = (om?.results ?? []).map((r) => ({
      name: r.name,
      region: r.admin1 ?? "",
      country: r.country ?? "",
      countryCode: (r.country_code ?? "").toUpperCase(),
      lat: r.latitude,
      lon: r.longitude,
      tz: r.timezone ?? "UTC",
    }));
    if (results.length > 0) return { results };
    const nom = await fetchJson<
      {
        name?: string;
        display_name: string;
        lat: string;
        lon: string;
        address?: { state?: string; country?: string; country_code?: string };
      }[]
    >(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(args.query)}&format=json&addressdetails=1&limit=6`,
      15000,
    );
    return {
      results: (nom ?? []).map((r) => ({
        name: r.name || r.display_name.split(",")[0] || args.query,
        region: r.address?.state ?? "",
        country: r.address?.country ?? "",
        countryCode: (r.address?.country_code ?? "").toUpperCase(),
        lat: parseFloat(r.lat),
        lon: parseFloat(r.lon),
        tz: "UTC",
      })),
    };
  },

  async reversePlace(args: { lat: number; lon: number }): Promise<ReverseResp> {
    // A named spot stays named: cache by ~100 m cell for 30 days.
    const cacheKey = `reverse:${args.lat.toFixed(3)},${args.lon.toFixed(3)}`;
    const cachedRev = cacheGet(cacheKey, 30 * 24 * 3600 * 1000);
    if (cachedRev) {
      try {
        return JSON.parse(cachedRev) as ReverseResp;
      } catch {
        /* fall through to a fresh lookup */
      }
    }
    // Name (Nominatim, CORS-open) and timezone resolve in parallel;
    // the timezone comes from the bundled tz-lookup dataset instead
    // of the server's timeapi.io call — offline and instant.
    let tz = "";
    try {
      tz = tzLookup(args.lat, args.lon) || "";
    } catch {
      tz = "";
    }
    const nom = await fetchJson<{
      name?: string;
      address?: {
        city?: string;
        town?: string;
        village?: string;
        hamlet?: string;
        county?: string;
        state?: string;
        country?: string;
        country_code?: string;
      };
    }>(
      `https://nominatim.openstreetmap.org/reverse?lat=${args.lat}&lon=${args.lon}&format=json&zoom=10`,
      10000,
    );
    const a = nom?.address ?? {};
    const name =
      a.city || a.town || a.village || a.hamlet || nom?.name || "Dropped pin";
    if (!tz) {
      const om = await fetchJson<{
        results?: {
          timezone?: string;
          latitude?: number;
          longitude?: number;
        }[];
      }>(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en&format=json`,
        7000,
      );
      const omResults = (om?.results ?? []).filter((r) => r.timezone);
      omResults.sort(
        (x, y) =>
          haversineKm(args.lat, args.lon, x.latitude ?? 0, x.longitude ?? 0) -
          haversineKm(args.lat, args.lon, y.latitude ?? 0, y.longitude ?? 0),
      );
      tz = omResults[0]?.timezone ?? "";
    }
    const result: ReverseResp = {
      name,
      region: a.state ?? a.county ?? "",
      country: a.country ?? "",
      countryCode: (a.country_code ?? "").toUpperCase(),
      tz: tz || "UTC",
    };
    cachePut(cacheKey, JSON.stringify(result));
    return result;
  },

  async getRadar(_args: Record<string, never>): Promise<RadarResp> {
    const data = await fetchJsonRetry<{
      host: string;
      radar: {
        past: { time: number; path: string }[];
        nowcast?: { time: number; path: string }[];
      };
    }>("https://api.rainviewer.com/public/weather-maps.json", 15000);
    const past = data?.radar?.past ?? [];
    const nowcast = data?.radar?.nowcast ?? [];
    const frames = [...past, ...nowcast]
      .filter((f) => typeof f.time === "number" && !!f.path)
      .sort((a, b) => a.time - b.time);
    if (!data || frames.length === 0) {
      throw new Error(
        "RainViewer didn't return any radar frames — give it a moment and retry.",
      );
    }
    const last = past[past.length - 1];
    return {
      host: data.host || "https://tilecache.rainviewer.com",
      path: last?.path ?? null,
      time: last?.time ?? null,
      frames,
    };
  },
};

// ApiResponse<C, "actionName"> resolves to that action's return type —
// the shape App.tsx was written against with the SDK client.
export type ApiResponse<C, K extends keyof C> =
  C[K] extends (...args: never[]) => Promise<infer R> ? R : never;
