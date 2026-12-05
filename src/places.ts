// Place model + the eight major-city tabs.
//
// The tabs are fixed by the user: El Paso, Minneapolis, Phoenix, Dallas,
// Denver, Los Angeles, Chicago, New York. Everything else in the world is
// reached by searching or tapping the map — never by adding tabs.
//
// Callsign lists are the well-known local stations used to seed the merged
// radio search (TuneIn + Radio Browser + direct-source routes); the dial lists the complete
// catalog both sources have for a place, and the player falls back
// through each station's stream variants at play time. Verified facts only: KELP tower frequencies and WXK-25 are
// from FAA/NWS data (AirNav/NFDC + weather.gov, checked at build time). No
// other city gets tower frequencies — none were verified for them.

export type Place = {
  key: string;
  name: string;
  region: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
  tz: string;
  kind: "city" | "picked" | "favorite";
  airportIcao?: string;
  regionQuery?: string;
  callsigns?: string[];
  // A freshly dropped pin applies instantly with this flag set: its
  // signals load immediately, and the reverse-geocode result refines
  // name/timezone in place when it lands. The dial waits for the real
  // name (its discovery searches by city name).
  provisional?: boolean;
};

export type CityDef = Place & { kind: "city" };

export const CITIES: CityDef[] = [
  {
    key: "el-paso",
    name: "El Paso",
    region: "Texas",
    country: "United States",
    countryCode: "US",
    lat: 31.7619,
    lon: -106.485,
    tz: "America/Denver",
    kind: "city",
    airportIcao: "KELP",
    regionQuery: "Texas",
    callsigns: [
      "KLAQ", "KSII", "KHRO", "KINT", "KVIV", "KTSM", "KBNA", "KHEY", "KPRR",
      "KOFX", "KROD", "KSVE", "KTEP", "XHEM",
    ],
  },
  {
    key: "minneapolis",
    name: "Minneapolis",
    region: "Minnesota",
    country: "United States",
    countryCode: "US",
    lat: 44.9778,
    lon: -93.265,
    tz: "America/Chicago",
    kind: "city",
    airportIcao: "KMSP",
    regionQuery: "Minnesota",
    callsigns: [
      "KNOW", "KCMP", "KMOJ", "KFAI", "KXXR", "KDWB", "KQRS", "KSTP",
      "WCCO", "KZJK", "KTIS", "KTCZ",
    ],
  },
  {
    key: "phoenix",
    name: "Phoenix",
    region: "Arizona",
    country: "United States",
    countryCode: "US",
    lat: 33.4484,
    lon: -112.074,
    tz: "America/Phoenix",
    kind: "city",
    airportIcao: "KPHX",
    regionQuery: "Arizona",
    callsigns: [
      "KLNZ", "KJZZ", "KDUS", "KFYI", "KTAR", "KUPD", "KSLX", "KESZ",
      "KYOT", "KDKB", "KNAI",
    ],
  },
  {
    key: "dallas",
    name: "Dallas",
    region: "Texas",
    country: "United States",
    countryCode: "US",
    lat: 32.7767,
    lon: -96.797,
    tz: "America/Chicago",
    kind: "city",
    airportIcao: "KDAL",
    regionQuery: "Texas",
    callsigns: [
      "KERA", "KKXT", "KRLD", "WBAP", "KTCK", "KLIF", "KHKS", "KLTY",
      "KDGE", "KZPS", "KVIL", "KDMX",
    ],
  },
  {
    key: "denver",
    name: "Denver",
    region: "Colorado",
    country: "United States",
    countryCode: "US",
    lat: 39.7392,
    lon: -104.9903,
    tz: "America/Denver",
    kind: "city",
    airportIcao: "KDEN",
    regionQuery: "Colorado",
    callsigns: [
      "KCFR", "KUVO", "KOA", "KBCO", "KTCL", "KQMT", "KIMN", "KXPK",
      "KJMN", "KALC", "KBPI", "KHOW",
    ],
  },
  {
    key: "los-angeles",
    name: "Los Angeles",
    region: "California",
    country: "United States",
    countryCode: "US",
    lat: 34.0522,
    lon: -118.2437,
    tz: "America/Los_Angeles",
    kind: "city",
    airportIcao: "KLAX",
    regionQuery: "California",
    callsigns: [
      "KCRW", "KPCC", "KFI", "KNX", "KROQ", "KIIS", "KLOS", "KPWR",
      "KBIG", "KOST", "KLVE", "KUSC",
    ],
  },
  {
    key: "chicago",
    name: "Chicago",
    region: "Illinois",
    country: "United States",
    countryCode: "US",
    lat: 41.8781,
    lon: -87.6298,
    tz: "America/Chicago",
    kind: "city",
    airportIcao: "KORD",
    regionQuery: "Illinois",
    callsigns: [
      "WBEZ", "WGN", "WBBM", "WLS", "WXRT", "WKQX", "WDRV", "WGCI",
      "WVON", "WTMX", "WLIT", "WFMT",
    ],
  },
  {
    key: "new-york",
    name: "New York",
    region: "New York",
    country: "United States",
    countryCode: "US",
    lat: 40.7128,
    lon: -74.006,
    tz: "America/New_York",
    kind: "city",
    airportIcao: "KJFK",
    regionQuery: "New York",
    callsigns: [
      "WNYC", "WFAN", "WABC", "WCBS", "WINS", "WHTZ", "WPLJ", "WBLS",
      "WQHT", "WKTU", "WFUV", "WBAI",
    ],
  },
];

// El Paso's verified extras (FAA data via AirNav/NFDC; NWS transmitter
// listing at weather.gov — both checked at build time, Dec 2026 cycle).
export const EL_PASO_EXTRAS = {
  towerFreqs: [
    { label: "Tower", freq: "118.3" },
    { label: "Ground", freq: "121.9" },
    { label: "ATIS", freq: "120.0" },
    { label: "Approach", freq: "119.15" },
    { label: "UNICOM", freq: "122.95" },
  ],
  airnavUrl: "http://www.airnav.com/airport/elp",
  nwr: {
    callsign: "WXK-25",
    freq: "162.475",
    name: "NOAA Weather Radio — El Paso",
    detail: "English all-hazards broadcast from Franklin Mountain. SAME code 048141.",
    spanish: "Spanish: WNG-652 · 162.550 MHz",
    url: "https://weatherradio.org/state/tx",
  },
};

// ---------- device persistence ----------

import type { StationData } from "./api";

const LS = {
  place: "ps:place",
  prevCity: "ps:prevCity",
  favorites: "ps:favorites",
  favStations: "ps-fav-stations-v1",
  layers: "ps:layers",
  basemap: "ps:basemap",
};

// Map views (basemaps) the user can switch between on the map console.
// All four are Esri ArcGIS Online tile services — key-free, verified by
// fetching live tiles over El Paso on 2026-12-04 (see DATA-PLAN.md).
export type BasemapKey = "dark" | "satellite" | "streets" | "terrain";

export const BASEMAP_OPTIONS: { key: BasemapKey; label: string; hint: string }[] = [
  { key: "dark", label: "Dark", hint: "Night chart — the original look" },
  { key: "satellite", label: "Satellite", hint: "Aerial imagery with place labels" },
  { key: "streets", label: "Streets", hint: "Roads, names and neighborhoods" },
  { key: "terrain", label: "Terrain", hint: "Topographic — hills, trails, contours" },
];

export function loadBasemap(): BasemapKey {
  try {
    const raw = localStorage.getItem(LS.basemap);
    if (raw === "satellite" || raw === "streets" || raw === "terrain") return raw;
  } catch {
    /* ignore */
  }
  return "dark";
}

export function saveBasemap(b: BasemapKey): void {
  try {
    localStorage.setItem(LS.basemap, b);
  } catch {
    /* ignore */
  }
}

export function loadPlace(): Place {
  try {
    const raw = localStorage.getItem(LS.place);
    if (raw) {
      const p = JSON.parse(raw) as Place;
      if (p && typeof p.lat === "number" && typeof p.lon === "number") return p;
    }
  } catch {
    /* ignore */
  }
  return CITIES[0] as CityDef;
}

export function savePlace(p: Place): void {
  try {
    localStorage.setItem(LS.place, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

export function loadPrevCityKey(): string {
  try {
    return localStorage.getItem(LS.prevCity) ?? "el-paso";
  } catch {
    return "el-paso";
  }
}

export function savePrevCityKey(k: string): void {
  try {
    localStorage.setItem(LS.prevCity, k);
  } catch {
    /* ignore */
  }
}

export function loadFavorites(): Place[] {
  try {
    const raw = localStorage.getItem(LS.favorites);
    if (raw) {
      const arr = JSON.parse(raw) as Place[];
      if (Array.isArray(arr)) return arr.filter((f) => f && f.name && f.lat);
    }
  } catch {
    /* ignore */
  }
  return [];
}

export function saveFavorites(f: Place[]): void {
  try {
    localStorage.setItem(LS.favorites, JSON.stringify(f));
  } catch {
    /* ignore */
  }
}

// ---------- favorite stations ----------
//
// A favorite station is a full snapshot of the dial entry — name,
// callsign, frequency, logo, tags and every stream variant — so it
// stays playable from the top of the Dial no matter which place is
// loaded, without depending on that place's catalog containing it.

export function loadFavStations(): StationData[] {
  try {
    const raw = localStorage.getItem(LS.favStations);
    if (raw) {
      const arr = JSON.parse(raw) as StationData[];
      if (Array.isArray(arr)) {
        return arr.filter(
          (s) => s && typeof s.name === "string" && Array.isArray(s.streams),
        );
      }
    }
  } catch {
    /* ignore */
  }
  return [];
}

export function saveFavStations(list: StationData[]): void {
  try {
    localStorage.setItem(LS.favStations, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function normStationName(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

// Identity for de-duplication: the same station reached through
// different sources is one favorite. Callsign decides when both sides
// carry one; a shared stream URL also proves identity; callsign-less
// entries fall back to their normalized name.
export function sameStation(
  a: Pick<StationData, "name" | "callsign" | "streams">,
  b: Pick<StationData, "name" | "callsign" | "streams">,
): boolean {
  if (a.callsign && b.callsign) return a.callsign === b.callsign;
  if (a.streams?.length && b.streams?.length) {
    const bStreams = new Set(b.streams);
    if (a.streams.some((u) => bStreams.has(u))) return true;
  }
  if (!a.callsign && !b.callsign) {
    return normStationName(a.name) === normStationName(b.name);
  }
  return false;
}

export type LayerKey =
  | "places"
  | "aircraft"
  | "iss"
  | "stations"
  | "airport"
  | "radar"
  | "quakes";

export type LayerState = Record<LayerKey, boolean>;

export const DEFAULT_LAYERS: LayerState = {
  places: true,
  aircraft: true,
  iss: true,
  stations: true,
  airport: true,
  radar: true,
  quakes: true,
};

export function loadLayers(): LayerState {
  try {
    const raw = localStorage.getItem(LS.layers);
    if (raw) return { ...DEFAULT_LAYERS, ...(JSON.parse(raw) as Partial<LayerState>) };
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_LAYERS };
}

export function saveLayers(l: LayerState): void {
  try {
    localStorage.setItem(LS.layers, JSON.stringify(l));
  } catch {
    /* ignore */
  }
}

export function placeKey(lat: number, lon: number, name: string): string {
  return `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${lat.toFixed(3)},${lon.toFixed(3)}`;
}

export function samePlace(a: Place, b: Place): boolean {
  return Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.01;
}
