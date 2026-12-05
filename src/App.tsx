// Planet Signals — radio, aircraft, satellites and the ground itself, live
// for any place on Earth. Eight major cities live on tabs; everything else
// is picked on the map or found by search, and any searched place can be
// starred into a favorite that sits beside the tabs.

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Hls from "hls.js";
import { api, type ApiResponse } from "./api";
import { MapView } from "./MapView";
import {
BASEMAP_OPTIONS,
CITIES,
EL_PASO_EXTRAS,
loadBasemap,
loadFavorites,
loadFavStations,
loadLayers,
loadPlace,
loadPrevCityKey,
placeKey,
samePlace,
sameStation,
saveBasemap,
saveFavorites,
saveFavStations,
saveLayers,
savePlace,
savePrevCityKey,
type BasemapKey,
type LayerKey,
type LayerState,
type Place,
} from "./places";

type WeatherResp = ApiResponse<typeof api, "getWeather">;
type SkyResp = ApiResponse<typeof api, "getSky">;
type GroundResp = ApiResponse<typeof api, "getGround">;
type Station = ApiResponse<typeof api, "getStations">["stations"][number];
type SearchResult = ApiResponse<typeof api, "searchPlaces">["results"][number];

// ---------- formatting helpers ----------

function fmtTemp(c: number | null | undefined, us: boolean): string {
  if (c == null) return "—";
  return us ? `${Math.round(c * 1.8 + 32)}°F` : `${Math.round(c)}°C`;
}

function fmtTime(iso: string, tz: string, style: "time" | "datetime" = "time"): string {
  try {
    const d = new Date(iso);
    if (style === "time") {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour: "numeric",
        minute: "2-digit",
      }).format(d);
    }
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(d);
  } catch {
    return iso;
  }
}

function fmtDay(dateStr: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
    }).format(new Date(`${dateStr}T12:00:00Z`));
  } catch {
    return dateStr;
  }
}

function compass(deg: number | null | undefined): string {
  if (deg == null) return "";
  const dirs = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
  ];
  return dirs[Math.round(deg / 22.5) % 16] ?? "";
}

function fmtWind(ms: number | null | undefined, us: boolean): string {
  if (ms == null) return "—";
  return us ? `${Math.round(ms * 2.237)} mph` : `${Math.round(ms * 3.6)} km/h`;
}

function symbolLabel(code: string): string {
  const base = code.replace(/_(day|night|polartwilight)$/, "");
  const map: Record<string, string> = {
    clearsky: "Clear sky",
    fair: "Fair",
    partlycloudy: "Partly cloudy",
    cloudy: "Cloudy",
    fog: "Fog",
    lightrain: "Light rain",
    rain: "Rain",
    heavyrain: "Heavy rain",
    lightrainshowers: "Light showers",
    rainshowers: "Showers",
    heavyrainshowers: "Heavy showers",
    lightsnow: "Light snow",
    snow: "Snow",
    heavysnow: "Heavy snow",
    lightsleet: "Light sleet",
    sleet: "Sleet",
    rainandthunder: "Rain & thunder",
    lightrainandthunder: "Light rain & thunder",
    heavyrainandthunder: "Heavy rain & thunder",
    snowandthunder: "Snow & thunder",
  };
  return map[base] ?? base.replace(/_/g, " ");
}

function timeUntil(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "now";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m > 0 ? `in ${h} h ${m} min` : `in ${h} h`;
  return `in ${Math.floor(h / 24)} d ${h % 24} h`;
}

type ViewTab = "dial" | "weather" | "airport" | "sky" | "earth";

const VIEW_TABS: { key: ViewTab; label: string }[] = [
  { key: "dial", label: "Dial" },
  { key: "weather", label: "Weather" },
  { key: "airport", label: "Airport" },
  { key: "sky", label: "Sky" },
  { key: "earth", label: "Earth" },
];

function loadViewTab(): ViewTab {
  try {
    const raw = localStorage.getItem("ps:viewTab");
    if (raw && VIEW_TABS.some((t) => t.key === raw)) return raw as ViewTab;
  } catch {
    /* ignore */
  }
  return "dial";
}

function scrollToMap() {
  document.getElementById("map")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function saveViewTab(t: ViewTab): void {
  try {
    localStorage.setItem("ps:viewTab", t);
  } catch {
    /* ignore */
  }
}

// ---------- small pieces ----------

function Kicker({ children, color = "var(--accent)" }: { children: React.ReactNode; color?: string }) {
  return (
    <p
      className="font-mono text-[11px] font-semibold tracking-[0.22em] uppercase"
      style={{ color }}
    >
      {children}
    </p>
  );
}

function SectionCard({
  id,
  children,
  className = "",
}: {
  id?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      className={`rounded-2xl border p-4 sm:p-5 ${className}`}
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      {children}
    </section>
  );
}

// A "stage front door": a service Planet Signals doesn't embed (its own
// player/site by design or terms) presented as a card in the app's design
// with one tap out — the original prototype's pattern for LiveATC, APRS,
// the mesh maps, WebSDR and RepeaterBook.
function FrontDoor({
  kicker,
  color,
  title,
  body,
  href,
  cta,
}: {
  kicker: string;
  color: string;
  title: string;
  body: string;
  href: string;
  cta: string;
}) {
  return (
    <div
      className="rounded-xl border px-3.5 py-3"
      style={{ borderColor: "var(--border)", background: "var(--space-surface-alt)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Kicker color={color}>{kicker}</Kicker>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="rounded-full px-3.5 py-1.5 text-[13px] font-bold"
          style={{ background: color, color: "#0a1c30" }}
        >
          {cta} ↗
        </a>
      </div>
      <p className="mt-1.5 text-sm font-bold">{title}</p>
      <p className="mt-0.5 text-sm" style={{ color: "var(--dim)" }}>
        {body}
      </p>
    </div>
  );
}

// WXRadio's NOAA Weather Radio directory is organized by state
// (weatherradio.org/state/<abbrev> — verified live for tx and mn).
// Only the states the tab cities sit in are mapped; any other US place
// falls back to the directory's front page rather than a guessed URL.
const NWR_STATE_ABBREV: Record<string, string> = {
  Texas: "tx",
  Minnesota: "mn",
  Arizona: "az",
  Colorado: "co",
  California: "ca",
  Illinois: "il",
  "New York": "ny",
};

function nwrDirectoryUrl(region: string): string {
  const ab = NWR_STATE_ABBREV[region];
  return ab ? `https://weatherradio.org/state/${ab}` : "https://weatherradio.org/";
}

// ---------- audio player ----------

type PlayerState = {
  station: Station | null;
  streamIndex: number;
  playing: boolean;
  connecting: boolean;
  error: string | null;
};

function stationKey(s: Station): string {
  return s.callsign ?? s.name;
}

// The player walks a station's stream variants in order: a dead URL,
// an expired token or a fatal HLS error advances to the next variant,
// and only when every variant has failed does the dial say so. A 12 s
// watchdog covers streams that hang without ever erroring.
function usePlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const playRef = useRef<{ station: Station; index: number } | null>(null);
  const connectingRef = useRef(false);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<PlayerState>({
    station: null,
    streamIndex: 0,
    playing: false,
    connecting: false,
    error: null,
  });

  const clearWatchdog = () => {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  };

  const fail = (station: Station, tried: number) => {
    playRef.current = null;
    connectingRef.current = false;
    clearWatchdog();
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setState({
      station,
      streamIndex: Math.max(tried - 1, 0),
      playing: false,
      connecting: false,
      error:
        tried > 1
          ? `None of ${station.name}'s ${tried} streams answered — the station may be down right now.`
          : `${station.name}'s stream didn't answer — the station may be down right now.`,
    });
  };
  const failRef = useRef(fail);
  failRef.current = fail;

  const attempt = (station: Station, index: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const url = station.streams[index];
    if (!url) {
      fail(station, index + 1);
      return;
    }
    playRef.current = { station, index };
    connectingRef.current = true;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    clearWatchdog();
    setState({
      station,
      streamIndex: index,
      playing: false,
      connecting: true,
      error: null,
    });
    watchdogRef.current = setTimeout(() => {
      advanceRef.current();
    }, 12_000);
    // iHeart's revma HLS endpoints carry no .m3u8 extension.
    const isHls = /\.m3u8($|\?)/i.test(url) || /ihrhls\.com/i.test(url);
    const nativeHls = audio.canPlayType("application/vnd.apple.mpegurl") !== "";
    if (isHls && !nativeHls && Hls.isSupported()) {
      const hls = new Hls({ maxBufferLength: 30 });
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(audio);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        void audio.play().catch(() => undefined);
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (data.fatal) advanceRef.current();
      });
    } else {
      audio.src = url;
      void audio.play().catch(() => {
        /* the element's error event or the watchdog advances */
      });
    }
  };
  const attemptRef = useRef(attempt);
  attemptRef.current = attempt;

  const advance = () => {
    const cur = playRef.current;
    if (!cur) return;
    if (cur.index + 1 < cur.station.streams.length) {
      attemptRef.current(cur.station, cur.index + 1);
    } else {
      failRef.current(cur.station, cur.station.streams.length);
    }
  };
  const advanceRef = useRef(advance);
  advanceRef.current = advance;

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "none";
    audioRef.current = audio;
    const onPlaying = () => {
      if (!playRef.current) return;
      clearWatchdog();
      connectingRef.current = false;
      setState((s) => ({ ...s, playing: true, connecting: false, error: null }));
    };
    const onPause = () => {
      if (!connectingRef.current) {
        setState((s) => ({ ...s, playing: false }));
      }
    };
    const onError = () => advanceRef.current();
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("error", onError);
    return () => {
      audio.pause();
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("error", onError);
      hlsRef.current?.destroy();
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
    };
  }, []);

  const stop = () => {
    const audio = audioRef.current;
    playRef.current = null;
    connectingRef.current = false;
    clearWatchdog();
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setState({
      station: null,
      streamIndex: 0,
      playing: false,
      connecting: false,
      error: null,
    });
  };

  const toggle = (station: Station) => {
    const audio = audioRef.current;
    if (!audio) return;
    const cur = state.station;
    if (cur && stationKey(cur) === stationKey(station) && !state.error) {
      if (state.playing || state.connecting) {
        // Pause: keep the stream loaded so resume is instant.
        audio.pause();
        playRef.current = null;
        connectingRef.current = false;
        clearWatchdog();
        setState((s) => ({ ...s, playing: false, connecting: false }));
      } else {
        // Resume the variant that was playing.
        playRef.current = { station, index: state.streamIndex };
        connectingRef.current = true;
        setState((s) => ({ ...s, connecting: true }));
        clearWatchdog();
        watchdogRef.current = setTimeout(() => {
          advanceRef.current();
        }, 12_000);
        void audio.play().catch(() => advanceRef.current());
      }
      return;
    }
    attempt(station, 0);
  };

  return { state, toggle, stop };
}

// ---------- layer definitions ----------

const LAYER_DEFS: { key: LayerKey; label: string; swatch: React.ReactNode }[] = [
  {
    key: "places",
    label: "Places",
    swatch: (
      <svg viewBox="0 0 24 30" width="15" height="19" aria-hidden="true"><path d="M12 29 C12 29 2 19.5 2 11.5 C2 5.7 6.5 1.5 12 1.5 C17.5 1.5 22 5.7 22 11.5 C22 19.5 12 29 12 29 Z" fill="#2dd4bf" /><circle cx="12" cy="11.5" r="4.2" fill="#04241f" /></svg>
    ),
  },
  {
    key: "aircraft",
    label: "Aircraft",
    swatch: (
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 1.8 L14.1 8.6 L21 12.6 L21 14.6 L14.1 13.2 L14.1 17.8 L16.6 19.9 L16.6 21.6 L12 20.7 L7.4 21.6 L7.4 19.9 L9.9 17.8 L9.9 13.2 L3 14.6 L3 12.6 L9.9 8.6 Z" fill="#e8f6ff" /></svg>
    ),
  },
  {
    key: "iss",
    label: "Satellites / ISS",
    swatch: (
      <svg viewBox="0 0 36 20" width="22" height="13" aria-hidden="true"><rect x="1" y="7" width="9" height="6" fill="#fbbf24" opacity="0.85" /><rect x="26" y="7" width="9" height="6" fill="#fbbf24" opacity="0.85" /><rect x="13" y="4" width="10" height="12" rx="2" transform="rotate(45 18 10)" fill="#fbbf24" /></svg>
    ),
  },
  {
    key: "stations",
    label: "Stations",
    swatch: (
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M6.5 6.5 A8 8 0 0 0 6.5 17.5 M17.5 6.5 A8 8 0 0 1 17.5 17.5" fill="none" stroke="#2dd4bf" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="12" r="2.6" fill="#2dd4bf" /></svg>
    ),
  },
  {
    key: "airport",
    label: "Airport",
    swatch: (
      <svg viewBox="0 0 26 26" width="17" height="17" aria-hidden="true"><rect x="1.5" y="1.5" width="23" height="23" rx="5" fill="#38bdf8" /><path d="M10 21 L11.2 11 L14.8 11 L16 21 Z" fill="#eaf7ff" /><rect x="9" y="6.5" width="8" height="4" rx="1" fill="#eaf7ff" /></svg>
    ),
  },
  {
    key: "radar",
    label: "Weather radar",
    swatch: (
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="#4ade80" strokeWidth="2" /><path d="M12 12 L19 6 A8.5 8.5 0 0 1 20.5 12 Z" fill="#4ade80" opacity="0.8" /></svg>
    ),
  },
  {
    key: "quakes",
    label: "Earth signals",
    swatch: (
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="none" stroke="#fb923c" strokeWidth="2" /><circle cx="12" cy="12" r="8.5" fill="none" stroke="#fb923c" strokeWidth="1.4" opacity="0.6" /></svg>
    ),
  },
];

// ---------- the app ----------

export function App() {
  const queryClient = useQueryClient();
  const [place, setPlace] = useState<Place>(() => loadPlace());
  const [prevCityKey, setPrevCityKey] = useState<string>(() => loadPrevCityKey());
  const [favorites, setFavorites] = useState<Place[]>(() => loadFavorites());
  const [favStations, setFavStations] = useState<Station[]>(() => loadFavStations());
  const [layers, setLayers] = useState<LayerState>(() => loadLayers());
  const [layersOpen, setLayersOpen] = useState(false);
  const [basemap, setBasemapState] = useState<BasemapKey>(() => loadBasemap());
  const [viewTab, setViewTabState] = useState<ViewTab>(() => loadViewTab());
  const [pickMode, setPickMode] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const player = usePlayer();

  const placeRef = useRef(place);
  placeRef.current = place;

  // ---------- full-screen map ----------
  // "native" = the browser's own fullscreen on the map console;
  // "fixed" = a full-viewport overlay fallback for browsers with no
  // element fullscreen (iPhone Safari) or an iframe that declines it.
  const mapWrapRef = useRef<HTMLDivElement | null>(null);
  const [fullMode, setFullMode] = useState<"off" | "native" | "fixed">("off");

  useEffect(() => {
    const onFsChange = () => {
      if (document.fullscreenElement === mapWrapRef.current) {
        setFullMode("native");
      } else {
        setFullMode((m) => (m === "native" ? "off" : m));
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    if (fullMode !== "fixed") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullMode("off");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullMode]);

  function toggleFullscreen() {
    if (fullMode === "native") {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (fullMode === "fixed") {
      setFullMode("off");
      return;
    }
    const el = mapWrapRef.current;
    if (el && typeof el.requestFullscreen === "function") {
      try {
        const p = el.requestFullscreen() as unknown as
          | Promise<void>
          | undefined;
        if (p && typeof p.then === "function") {
          p.then(
            () => setFullMode("native"),
            () => setFullMode("fixed"),
          );
        }
        // A return of undefined (older Safari) leaves native mode to
        // the fullscreenchange listener.
      } catch {
        setFullMode("fixed");
      }
    } else {
      setFullMode("fixed");
    }
  }

  const prevCity = CITIES.find((c) => c.key === prevCityKey) ?? CITIES[0]!;
  const isUS = place.countryCode === "US";

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim()), 350);
    return () => clearTimeout(t);
  }, [searchText]);

  // Three independent branch queries — weather, sky, ground — so
  // each panel renders the moment its own data lands instead of
  // every panel waiting on the slowest feed (the old single
  // snapshot query did exactly that, and one dropped feed emptied
  // the whole page). The server caches each branch briefly and
  // serves its last good payload when a feed drops, so these
  // refetches are cheap.
  const branchArgs = {
    lat: place.lat,
    lon: place.lon,
    tz: place.tz,
    countryCode: place.countryCode,
    airportIcao: place.airportIcao ?? "",
  };
  const weatherQuery = useQuery({
    queryKey: ["weather", place.key, place.lat, place.lon],
    queryFn: () => api.getWeather(branchArgs),
    refetchInterval: 300_000,
    staleTime: 60_000,
    retry: 1,
  });
  const skyQuery = useQuery({
    queryKey: ["sky", place.key, place.lat, place.lon],
    queryFn: () => api.getSky(branchArgs),
    refetchInterval: 60_000,
    staleTime: 20_000,
    retry: 1,
  });
  const groundQuery = useQuery({
    queryKey: ["ground", place.key, place.lat, place.lon],
    queryFn: () => api.getGround(branchArgs),
    refetchInterval: 180_000,
    staleTime: 60_000,
    retry: 1,
  });

  const stationsQuery = useQuery({
    queryKey: ["stations", place.key, place.lat, place.lon],
    queryFn: () =>
      api.getStations({
        lat: place.lat,
        lon: place.lon,
        tz: place.tz,
        countryCode: place.countryCode,
        airportIcao: place.airportIcao ?? "",
        city: place.name,
        region: place.regionQuery ?? place.region,
        callsigns: place.callsigns ?? [],
      }),
    // The dial's discovery searches by city name, so it waits until a
    // dropped pin has been named; every other layer starts instantly.
    enabled: !place.provisional,
    staleTime: 10 * 60_000,
    retry: 1,
  });

  const radarQuery = useQuery({
    queryKey: ["radar"],
    queryFn: () => api.getRadar({}),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  });

  // Radar loop: frames play through in time order on the map; the
  // Weather tab carries the full controls (scrub, speed), and a
  // compact play/pause + frame-time chip sits on the map itself.
  const radarFrames = useMemo(
    () => radarQuery.data?.frames ?? [],
    [radarQuery.data],
  );
  // Radar belongs to the Weather tab: the overlay, its status chip
  // and the loop animation exist only while that tab is active. On
  // every other tab the map carries no radar at all — previously the
  // "Radar loading…" chip sat on the map under every tab.
  const radarOnMap = layers.radar && viewTab === "weather";
  // The layer set the map actually receives: identical to the user's
  // toggles except radar, which is tab-gated as above. Memoized so
  // the map's marker layers don't rebuild on unrelated renders.
  const mapLayers = useMemo(
    () => ({ ...layers, radar: radarOnMap }),
    [layers, radarOnMap],
  );
  const [radarIdx, setRadarIdx] = useState(0);
  const [radarPlaying, setRadarPlaying] = useState(true);
  const [radarDelay, setRadarDelay] = useState(900);
  useEffect(() => {
    if (radarIdx > radarFrames.length - 1) {
      setRadarIdx(Math.max(radarFrames.length - 1, 0));
    }
  }, [radarFrames, radarIdx]);
  useEffect(() => {
    if (!radarPlaying || !radarOnMap || radarFrames.length < 2) return;
    const id = setInterval(
      () => setRadarIdx((i) => (i + 1) % radarFrames.length),
      radarDelay,
    );
    return () => clearInterval(id);
  }, [radarPlaying, radarOnMap, radarFrames.length, radarDelay]);
  const radarFrame =
    radarFrames[Math.min(radarIdx, Math.max(radarFrames.length - 1, 0))];
  const radarProp = useMemo(
    () =>
      radarQuery.data
        ? {
            host: radarQuery.data.host,
            path: radarFrame?.path ?? radarQuery.data.path,
          }
        : null,
    [radarQuery.data, radarFrame],
  );

  const searchQuery = useQuery({
    queryKey: ["search", debouncedSearch],
    queryFn: () => api.searchPlaces({ query: debouncedSearch }),
    enabled: debouncedSearch.length >= 2,
    staleTime: 60_000,
  });

  const reverseMutation = useMutation({
    mutationFn: (coords: { lat: number; lon: number }) => api.reversePlace(coords),
    retry: 1,
    onSuccess: (res, coords) => {
      const cur = placeRef.current;
      // Refine only the pin this lookup belongs to — if the user has
      // already moved on to another place, the answer is stale.
      if (
        !cur.provisional ||
        Math.abs(cur.lat - coords.lat) > 0.01 ||
        Math.abs(cur.lon - coords.lon) > 0.01
      ) {
        return;
      }
      applyPlace({
        ...cur,
        name: res.name,
        region: res.region,
        country: res.country,
        countryCode: res.countryCode,
        tz: res.tz || "UTC",
        regionQuery: res.region,
        provisional: false,
      });
      // The instant load ran with UTC and no country (no NWS layer,
      // dial held back) — refetch everything under the real place facts.
      void queryClient.invalidateQueries({ queryKey: ["weather"] });
      void queryClient.invalidateQueries({ queryKey: ["sky"] });
      void queryClient.invalidateQueries({ queryKey: ["ground"] });
      void queryClient.invalidateQueries({ queryKey: ["stations"] });
    },
    onError: (_err, coords) => {
      const cur = placeRef.current;
      if (
        !cur.provisional ||
        Math.abs(cur.lat - coords.lat) > 0.01 ||
        Math.abs(cur.lon - coords.lon) > 0.01
      ) {
        return;
      }
      // Naming failed: keep the pin and the signals already loading
      // for it — the place loads under its "Dropped pin" label rather
      // than never loading at all.
      applyPlace({ ...cur, provisional: false });
    },
  });

  // A pin dropped in a previous session, restored still unnamed:
  // finish naming it now.
  const restoredPinRef = useRef(false);
  useEffect(() => {
    if (restoredPinRef.current) return;
    restoredPinRef.current = true;
    const p = placeRef.current;
    if (p.provisional) reverseMutation.mutate({ lat: p.lat, lon: p.lon });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A dropped pin applies IMMEDIATELY: every layer starts loading
  // from the coordinates alone, and the reverse geocode refines the
  // name in place when it lands. (Before, the tap waited on the full
  // naming chain before anything loaded — a slow or failed lookup
  // meant the pin never loaded at all.)
  function handlePick(lat: number, lon: number) {
    applyPlace({
      key: `pin@${lat.toFixed(3)},${lon.toFixed(3)}`,
      name: "Dropped pin",
      region: "",
      country: "",
      countryCode: "",
      lat,
      lon,
      tz: "UTC",
      kind: "picked",
      provisional: true,
    });
    setPickMode(false);
    reverseMutation.mutate({ lat, lon });
  }

  function applyPlace(p: Place) {
    setPlace(p);
    savePlace(p);
  }

  function setViewTab(t: ViewTab) {
    setViewTabState(t);
    saveViewTab(t);
  }

  function selectCity(city: (typeof CITIES)[number]) {
    setPrevCityKey(city.key);
    savePrevCityKey(city.key);
    applyPlace(city);
    setPickMode(false);
  }

  function returnToPrevCity() {
    applyPlace(prevCity);
  }

  function isFavorite(p: Place): boolean {
    return favorites.some((f) => samePlace(f, p));
  }

  function toggleFavorite(p: Place) {
    setFavorites((prev) => {
      const next = prev.some((f) => samePlace(f, p))
        ? prev.filter((f) => !samePlace(f, p))
        : [...prev, { ...p, kind: "favorite" as const, key: placeKey(p.lat, p.lon, p.name) }];
      saveFavorites(next);
      return next;
    });
  }

  function removeFavorite(f: Place) {
    setFavorites((prev) => {
      const next = prev.filter((x) => !samePlace(x, f));
      saveFavorites(next);
      return next;
    });
    if (samePlace(place, f) && place.kind !== "city") {
      returnToPrevCity();
    }
  }

  function isFavStation(s: Station): boolean {
    return favStations.some((f) => sameStation(f, s));
  }

  function toggleFavStation(s: Station) {
    setFavStations((prev) => {
      const next = prev.some((f) => sameStation(f, s))
        ? prev.filter((f) => !sameStation(f, s))
        : [
            ...prev,
            {
              ...s,
              streams: [...s.streams],
              sources: [...s.sources],
            },
          ];
      saveFavStations(next);
      return next;
    });
  }

  // One row renderer for both the local catalog and the favorite
  // stations section, so play state and the star stay in sync wherever
  // a station appears.
  function renderStationRow(s: Station) {
    const isCurrent =
      player.state.station !== null &&
      stationKey(player.state.station) === stationKey(s);
    const isPlaying = isCurrent && player.state.playing;
    const isConnecting = isCurrent && player.state.connecting;
    const noStream = s.streams.length === 0;
    const fav = isFavStation(s);
    return (
      <li
        key={stationKey(s)}
        className="flex items-center gap-2 py-2.5 min-[480px]:gap-3"
        style={{ borderColor: "var(--border)" }}
      >
        <button
          type="button"
          disabled={noStream}
          aria-label={
            noStream
              ? `${s.name} — no stream listed`
              : isPlaying
                ? `Pause ${s.name}`
                : isConnecting
                  ? `Connecting to ${s.name} — trying stream ${player.state.streamIndex + 1} of ${s.streams.length}`
                  : `Play ${s.name}`
          }
          aria-pressed={isPlaying}
          onClick={() => player.toggle(s)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-bold disabled:opacity-40"
          style={{
            background: isCurrent ? "var(--accent)" : "var(--space-surface-alt)",
            color: isCurrent ? "#04241f" : "var(--accent)",
            border: "1px solid var(--border)",
          }}
        >
          {isPlaying ? "❚❚" : isConnecting ? "…" : noStream ? "—" : "▶"}
        </button>
        {s.favicon ? (
          <img
            src={s.favicon}
            alt=""
            width={34}
            height={34}
            className="h-[34px] w-[34px] shrink-0 rounded-lg object-cover"
            loading="lazy"
            onError={(e) => {
              (e.target as HTMLImageElement).style.display = "none";
            }}
          />
        ) : (
          <span
            className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-bold"
            style={{ background: "var(--space-surface-alt)", color: "var(--accent)" }}
            aria-hidden="true"
          >
            {(s.callsign ?? "FM").slice(0, 4)}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-snug font-semibold">
            {s.name}
            {isPlaying && (
              <span className="ml-2 font-mono text-[10px] font-bold tracking-widest" style={{ color: "#f87171" }}>
                ● LIVE
              </span>
            )}
            {isConnecting && (
              <span className="ml-2 font-mono text-[10px] font-bold tracking-widest" style={{ color: "#fbbf24" }}>
                {player.state.streamIndex > 0
                  ? `STREAM ${player.state.streamIndex + 1}/${s.streams.length}`
                  : "CONNECTING"}
              </span>
            )}
          </p>
          <p className="truncate text-[13px]" style={{ color: "var(--dim)" }}>
            <span className="min-[480px]:hidden">{s.sources.join(" · ")} · </span>
            {[
              s.freq,
              s.tags?.split(",").slice(0, 2).join(" · "),
              s.bitrate ? `${s.bitrate} kbps` : null,
              noStream
                ? "no stream listed"
                : s.streams.length > 1
                  ? `${s.streams.length} streams`
                  : null,
            ]
              .filter(Boolean)
              .join(" · ") || "Live stream"}
          </p>
        </div>
        <span
          className="shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] tracking-wide max-[479px]:hidden"
          style={{ borderColor: "var(--border)", color: "var(--dim)" }}
        >
          {s.sources.join(" · ")}
        </span>
        <button
          type="button"
          aria-label={
            fav
              ? `Remove ${s.name} from favorite stations`
              : `Save ${s.name} as a favorite station`
          }
          aria-pressed={fav}
          onClick={() => toggleFavStation(s)}
          className="shrink-0 px-1 text-lg leading-none"
          style={{ color: fav ? "#fbbf24" : "var(--dim)" }}
        >
          {fav ? "★" : "☆"}
        </button>
        {s.homepage && (
          <a
            href={s.homepage}
            target="_blank"
            rel="noreferrer"
            aria-label={`${s.name} website`}
            className="shrink-0 px-1 text-sm"
            style={{ color: "var(--dim)" }}
          >
            ↗
          </a>
        )}
      </li>
    );
  }

  function selectSearchResult(r: SearchResult) {
    const picked: Place = {
      key: placeKey(r.lat, r.lon, r.name),
      name: r.name,
      region: r.region,
      country: r.country,
      countryCode: r.countryCode,
      lat: r.lat,
      lon: r.lon,
      tz: r.tz || "UTC",
      kind: "picked",
      regionQuery: r.region,
    };
    applyPlace(picked);
    setSearchText("");
    setDebouncedSearch("");
  }

  function setBasemap(b: BasemapKey) {
    setBasemapState(b);
    saveBasemap(b);
  }

  function toggleLayer(k: LayerKey) {
    setLayers((prev) => {
      const next = { ...prev, [k]: !prev[k] };
      saveLayers(next);
      return next;
    });
  }

  function setAllLayers(on: boolean) {
    const next = Object.fromEntries(
      LAYER_DEFS.map((d) => [d.key, on]),
    ) as unknown as LayerState;
    setLayers(next);
    saveLayers(next);
  }

  const wx: WeatherResp | undefined = weatherQuery.data;
  const skyD: SkyResp | undefined = skyQuery.data;
  const gnd: GroundResp | undefined = groundQuery.data;
  const anyBranch = wx ?? skyD ?? gnd;
  const allBranchesFailed =
    !anyBranch && weatherQuery.isError && skyQuery.isError && groundQuery.isError;
  const fetchedAt = wx?.fetchedAt ?? skyD?.fetchedAt ?? gnd?.fetchedAt;
  const stations = stationsQuery.data?.stations ?? [];
  const geoStations = useMemo(
    () => stations.filter((s) => s.lat != null && s.lon != null),
    [stations],
  );
  const nextPass = skyD?.sky.passes[0];
  const layerCounts: Record<LayerKey, number> = {
    places: 1,
    aircraft: skyD?.aircraft.count ?? 0,
    iss: skyD?.sky.passes.length ?? 0,
    stations: geoStations.length,
    airport: gnd?.airport ? 1 : 0,
    radar: radarQuery.data?.path ? 1 : 0,
    quakes: gnd?.quakes.length ?? 0,
  };
  const layersOn = LAYER_DEFS.filter((d) => layers[d.key]).length;
  const tabBadges: Record<ViewTab, string> = {
    dial: stationsQuery.data ? `${stations.length}` : "…",
    weather: wx?.weather.current
      ? fmtTemp(wx.weather.current.tempC, isUS)
      : "…",
    airport: gnd?.airport ? gnd.airport.icao : "—",
    sky: skyD ? `${skyD.aircraft.count} ✈` : "…",
    earth: gnd ? `${gnd.quakes.length}` : "…",
  };

  const tickerParts: string[] = [];
  if (skyD) {
    tickerParts.push(
      skyD.aircraft.ok
        ? `${skyD.aircraft.count} aircraft overhead`
        : "ADS-B feed quiet",
    );
    if (skyD.sky.kp != null) tickerParts.push(`Kp ${skyD.sky.kp.toFixed(1)}`);
  }
  if (wx && wx.weather.todayMaxC != null && wx.weather.todaySymbol) {
    tickerParts.push(
      `Today: ${fmtTemp(wx.weather.todayMaxC, isUS)} ${symbolLabel(wx.weather.todaySymbol)}`,
    );
  }
  if (nextPass) {
    tickerParts.push(`${nextPass.sat} pass ${timeUntil(nextPass.rise)}`);
  }

  const refreshing =
    weatherQuery.isFetching ||
    skyQuery.isFetching ||
    groundQuery.isFetching ||
    stationsQuery.isFetching;

  return (
    <div
      className="mx-auto w-full max-w-3xl px-4 pt-5 pb-40"
      style={{ color: "var(--text)" }}
    >
      {/* ---------- header ---------- */}
      <div className="flex items-center gap-2">
        <span
          className="inline-block h-2.5 w-2.5 rounded-full"
          style={{ background: "var(--accent)" }}
          aria-hidden="true"
        />
        <Kicker>
          Planet Signals · {place.name}
          {place.region ? `, ${place.region}` : ""}
        </Kicker>
      </div>
      <h1 className="mt-2 text-4xl font-extrabold tracking-tight sm:text-5xl">
        {place.name} is transmitting.
      </h1>
      <p className="mt-3 max-w-xl text-base" style={{ color: "var(--dim)" }}>
        Radio, aircraft, satellites and the ground itself — live in one place.
        Tap a signal and it plays here.
      </p>
      <div className="mt-4 flex items-center gap-3">
        <button
          type="button"
          aria-label="Refresh all live data"
          disabled={refreshing}
          onClick={() => {
            void queryClient.invalidateQueries({ queryKey: ["weather"] });
            void queryClient.invalidateQueries({ queryKey: ["sky"] });
            void queryClient.invalidateQueries({ queryKey: ["ground"] });
            void queryClient.invalidateQueries({ queryKey: ["stations"] });
            void queryClient.invalidateQueries({ queryKey: ["radar"] });
          }}
          className="rounded-full border px-4 py-1.5 text-sm font-semibold disabled:opacity-50"
          style={{ borderColor: "var(--border)", background: "var(--surface)" }}
        >
          {refreshing ? "Refreshing…" : "↻ Refresh"}
        </button>
        <span
          className="font-mono text-[11px]"
          style={{ color: allBranchesFailed ? "#fca5a5" : "var(--dim)" }}
          role={allBranchesFailed ? "alert" : undefined}
        >
          {fetchedAt
            ? `fetched ${fmtTime(fetchedAt, place.tz)} ${place.name} time`
            : allBranchesFailed
              ? "Live sources didn't answer — tap Refresh to retry"
              : "fetching live sources…"}
        </span>
      </div>
      <p
        className="mt-4 truncate font-mono text-[13px]"
        style={{ color: "var(--accent)" }}
        aria-live="polite"
      >
        {tickerParts.length > 0
          ? tickerParts.join("  ·  ")
          : allBranchesFailed
            ? "Live sources didn't answer — tap Refresh to retry."
            : "Tuning in…"}
      </p>

      {/* ---------- city tabs + picked place + favorites ---------- */}
      <div className="mt-6">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="font-mono text-[11px] tracking-[0.18em] uppercase"
            style={{ color: "var(--dim)" }}
          >
            Major cities
          </span>
          {CITIES.map((c) => {
            const active = place.kind === "city" && place.key === c.key;
            return (
              <button
                key={c.key}
                type="button"
                aria-label={`Show ${c.name}`}
                aria-pressed={active}
                onClick={() => selectCity(c)}
                className="rounded-full border px-4 py-1.5 text-sm font-semibold"
                style={{
                  borderColor: active ? "var(--accent)" : "var(--border)",
                  background: active ? "var(--accent)" : "var(--surface)",
                  color: active ? "#04241f" : "var(--text)",
                }}
              >
                {c.name}
              </button>
            );
          })}
          {place.kind !== "city" && (
            <>
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-bold"
                style={{ background: "#f59e0b", color: "#231300" }}
              >
                <svg viewBox="0 0 24 30" width="11" height="14" aria-hidden="true"><path d="M12 29 C12 29 2 19.5 2 11.5 C2 5.7 6.5 1.5 12 1.5 C17.5 1.5 22 5.7 22 11.5 C22 19.5 12 29 12 29 Z" fill="#231300" /></svg>
                {place.name}
              </span>
              <button
                type="button"
                aria-label={`Remove ${place.name} and return to ${prevCity.name}`}
                onClick={returnToPrevCity}
                className="rounded-full border px-3 py-1.5 text-sm font-bold"
                style={{ borderColor: "var(--border)", background: "var(--surface)" }}
              >
                ×
              </button>
              <button
                type="button"
                aria-label={
                  isFavorite(place)
                    ? `Remove ${place.name} from favorites`
                    : `Favorite ${place.name}`
                }
                aria-pressed={isFavorite(place)}
                onClick={() => toggleFavorite(place)}
                className="rounded-full border px-4 py-1.5 text-sm font-semibold"
                style={{
                  borderColor: isFavorite(place) ? "#fbbf24" : "var(--border)",
                  background: "var(--surface)",
                  color: isFavorite(place) ? "#fbbf24" : "var(--text)",
                }}
              >
                {isFavorite(place) ? "★" : "☆"} Favorite {place.name}
              </button>
            </>
          )}
        </div>
        {favorites.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] tracking-[0.18em] uppercase" style={{ color: "#fbbf24" }}>
              ★ Favorites
            </span>
            {favorites.map((f) => {
              const active = samePlace(place, f) && place.kind !== "city";
              return (
                <span key={f.key} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Show favorite ${f.name}`}
                    aria-pressed={active}
                    onClick={() => applyPlace(f)}
                    className="rounded-full border px-4 py-1.5 text-sm font-semibold"
                    style={{
                      borderColor: "#fbbf24",
                      background: active ? "#fbbf24" : "var(--surface)",
                      color: active ? "#231a02" : "#fbbf24",
                    }}
                  >
                    ★ {f.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${f.name} from favorites`}
                    onClick={() => removeFavorite(f)}
                    className="rounded-full border px-2.5 py-1.5 text-sm font-bold"
                    style={{ borderColor: "var(--border)", background: "var(--surface)" }}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* ---------- search ---------- */}
      <div className="mt-6">
        <Kicker color="var(--dim)">Anywhere else — search any place on Earth</Kicker>
        <div className="relative mt-2">
          <input
            type="search"
            name="query"
            autoComplete="off"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Try Flagstaff, London, Tokyo…"
            aria-label="Search any place on Earth"
            className="w-full rounded-full border px-5 py-2.5 text-base outline-none"
            style={{
              borderColor: "var(--border)",
              background: "var(--surface)",
              color: "var(--text)",
            }}
          />
          {debouncedSearch.length >= 2 && (
            <div
              className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-2xl border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              {searchQuery.isPending && (
                <p className="px-4 py-3 text-sm" style={{ color: "var(--dim)" }}>
                  Searching the planet…
                </p>
              )}
              {searchQuery.data && searchQuery.data.results.length === 0 && (
                <p className="px-4 py-3 text-sm" style={{ color: "var(--dim)" }}>
                  No place by that name — try a different spelling.
                </p>
              )}
              {(searchQuery.data?.results ?? []).map((r) => {
                const fav = isFavorite({
                  ...r,
                  key: placeKey(r.lat, r.lon, r.name),
                  kind: "picked",
                });
                return (
                  <div
                    key={`${r.name}-${r.lat}-${r.lon}`}
                    className="flex items-center gap-2 border-b px-2 py-1 last:border-b-0"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <button
                      type="button"
                      aria-label={`Load ${r.name}, ${r.region} ${r.country}`}
                      onClick={() => selectSearchResult(r)}
                      className="flex-1 rounded-lg px-3 py-2 text-left"
                    >
                      <span className="block text-base font-semibold">{r.name}</span>
                      <span className="block text-sm" style={{ color: "var(--dim)" }}>
                        {[r.region, r.country].filter(Boolean).join(", ")}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={fav ? `Remove ${r.name} from favorites` : `Favorite ${r.name}`}
                      aria-pressed={fav}
                      onClick={() =>
                        toggleFavorite({
                          key: placeKey(r.lat, r.lon, r.name),
                          name: r.name,
                          region: r.region,
                          country: r.country,
                          countryCode: r.countryCode,
                          lat: r.lat,
                          lon: r.lon,
                          tz: r.tz || "UTC",
                          kind: "picked",
                          regionQuery: r.region,
                        })
                      }
                      className="rounded-full px-3 py-2 text-lg"
                      style={{ color: fav ? "#fbbf24" : "var(--dim)" }}
                    >
                      {fav ? "★" : "☆"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--dim)" }}>
          …or turn on <strong style={{ color: "var(--text)" }}>Pick a place</strong> on
          the map and tap anywhere. Every panel in the dock below — Dial, Weather, Airport,
          Sky, Earth — refills for that place. Tap the ☆ on a search result to favorite
          it; favorites stay beside the city tabs above, and their × removes them.
        </p>
      </div>

      {/* ---------- stage cards ---------- */}
      <div className="mt-5 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3" aria-label="Stage">
        <button
          type="button"
          aria-label="Show Sky tab — satellite passes"
          onClick={() => setViewTab("sky")}
          className="rounded-2xl border p-4 text-left"
          style={{
            background: "var(--surface)",
            borderColor: viewTab === "sky" ? "#fbbf24" : "var(--border)",
          }}
        >
          <Kicker color="#fbbf24">
            Satellite pass{nextPass ? ` · ${timeUntil(nextPass.rise)}` : ""}
          </Kicker>
          <p className="mt-1.5 text-xl font-bold">
            {nextPass
              ? nextPass.sat
              : skyD
                ? "No bright pass soon"
                : skyQuery.isError
                  ? "Passes unavailable"
                  : "Computing passes…"}
          </p>
          <p className="mt-0.5 truncate text-sm" style={{ color: "var(--dim)" }}>
            {nextPass
              ? `Peaks ${nextPass.maxEl}° over ${place.name} · ${fmtTime(nextPass.peak, place.tz)}`
              : "AMSAT orbital data, propagated live"}
          </p>
        </button>
        <button
          type="button"
          aria-label="Show aircraft on the map"
          onClick={scrollToMap}
          className="rounded-2xl border p-4 text-left"
          style={{
            background: "var(--surface)",
            borderColor: "var(--border)",
          }}
        >
          <Kicker color="#7dd3fc">The sky · ADS-B live</Kicker>
          <p className="mt-1.5 text-xl font-bold">
            {skyD
              ? `${skyD.aircraft.count} aircraft overhead`
              : skyQuery.isError
                ? "ADS-B unavailable"
                : "Listening…"}
          </p>
          <p className="mt-0.5 truncate text-sm" style={{ color: "var(--dim)" }}>
            Every transponder within 60 nm · planes point where they&apos;re going
          </p>
        </button>
        <button
          type="button"
          aria-label="Show Weather tab"
          onClick={() => setViewTab("weather")}
          className="rounded-2xl border p-4 text-left min-[420px]:col-span-2 md:col-span-1"
          style={{
            background: "var(--surface)",
            borderColor: viewTab === "weather" ? "#4ade80" : "var(--border)",
          }}
        >
          <Kicker color="#4ade80">
            Weather{wx ? ` · ${wx.weather.source}` : ""}
          </Kicker>
          <p className="mt-1.5 text-xl font-bold">
            {wx
              ? wx.weather.alerts.length > 0
                ? `${wx.weather.alerts.length} active alert${wx.weather.alerts.length > 1 ? "s" : ""}`
                : "No active alerts"
              : weatherQuery.isError
                ? "Forecast unavailable"
                : "Fetching forecast…"}
          </p>
          <p className="mt-0.5 truncate text-sm" style={{ color: "var(--dim)" }}>
            {wx?.weather.current
              ? `${fmtTemp(wx.weather.observed?.tempC ?? wx.weather.current.tempC, isUS)} ${wx.weather.observed?.textDescription || symbolLabel(wx.weather.current.symbol)} · full detail, written forecast & radar loop`
              : "Current conditions, hourly, daily and radar"}
          </p>
        </button>
      </div>

      {/* ---------- map console (always on stage) ---------- */}
      <div
        id="map"
        ref={mapWrapRef}
        className={`ps-map-shell relative overflow-hidden border ${
          fullMode === "fixed"
            ? "ps-map-fixed fixed inset-0 z-[9999] h-[100dvh]"
            : "mt-4 rounded-2xl"
        }`}
        style={{ borderColor: "var(--border)", background: "var(--bg)" }}
      >
        <MapView
          place={place}
          aircraft={skyD?.aircraft.list ?? []}
          iss={skyD?.sky.iss ?? null}
          airport={gnd?.airport ?? null}
          stations={geoStations}
          quakes={gnd?.quakes ?? []}
          layers={mapLayers}
          radar={radarProp}
          basemap={basemap}
          pickMode={pickMode}
          onPick={handlePick}
        />
        <div
          className="pointer-events-none absolute bottom-3 left-3 z-[500] max-w-[70%] rounded-full px-3.5 py-1.5 text-[12.5px] font-medium"
          style={{ background: "rgba(4,16,31,0.82)", color: "var(--text)" }}
        >
          {pickMode
            ? "Tap anywhere on Earth to load that place"
            : reverseMutation.isPending
              ? "Naming that place…"
              : "Drag to explore · pinch or scroll to zoom · tap a pin"}
        </div>
        {radarOnMap && radarFrame && (
          <div
            className="absolute right-3 bottom-3 z-[500] flex items-center gap-2 rounded-full py-1.5 pr-3.5 pl-1.5"
            style={{ background: "rgba(4,16,31,0.82)", color: "var(--text)" }}
          >
            <button
              type="button"
              aria-label={radarPlaying ? "Pause radar loop" : "Play radar loop"}
              aria-pressed={radarPlaying}
              onClick={() => setRadarPlaying((v) => !v)}
              className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold"
              style={{ background: "var(--accent)", color: "#04241f" }}
            >
              {radarPlaying ? "❚❚" : "▶"}
            </button>
            <span className="font-mono text-[11px]">
              Radar{" "}
              {fmtTime(new Date(radarFrame.time * 1000).toISOString(), place.tz)}
            </span>
          </div>
        )}
        {radarOnMap && !radarFrame && (
          <div
            className="absolute right-3 bottom-3 z-[500] flex items-center gap-2 rounded-full py-1.5 pr-3.5 pl-3.5"
            style={{ background: "rgba(4,16,31,0.82)", color: "var(--text)" }}
            role="status"
          >
            {radarQuery.isError ? (
              <>
                <span className="text-[12px] font-medium">Radar didn&apos;t load</span>
                <button
                  type="button"
                  aria-label="Retry radar"
                  onClick={() => void radarQuery.refetch()}
                  className="rounded-full px-2.5 py-0.5 text-[12px] font-bold"
                  style={{ background: "var(--accent)", color: "#04241f" }}
                >
                  Retry
                </button>
              </>
            ) : (
              <span className="font-mono text-[11px]">Radar loading…</span>
            )}
          </div>
        )}
        <div className="absolute top-3 right-3 z-[500] flex flex-col items-end gap-2">
          <button
            type="button"
            aria-label={pickMode ? "Turn off pick a place" : "Turn on pick a place — tap the map to load a place"}
            aria-pressed={pickMode}
            onClick={() => setPickMode((v) => !v)}
            className="rounded-full border px-3.5 py-1.5 text-[13px] font-semibold shadow"
            style={{
              borderColor: pickMode ? "#f59e0b" : "var(--border)",
              background: pickMode ? "#f59e0b" : "rgba(10,28,48,0.92)",
              color: pickMode ? "#231300" : "var(--text)",
            }}
          >
            <span className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 24 30" width="11" height="14" aria-hidden="true"><path d="M12 29 C12 29 2 19.5 2 11.5 C2 5.7 6.5 1.5 12 1.5 C17.5 1.5 22 5.7 22 11.5 C22 19.5 12 29 12 29 Z" fill={pickMode ? "#231300" : "#f59e0b"} /></svg>
              Pick a place
            </span>
          </button>
          <button
            type="button"
            aria-label={`Map layers — ${layersOn} of ${LAYER_DEFS.length} on`}
            aria-expanded={layersOpen}
            onClick={() => setLayersOpen((v) => !v)}
            className="rounded-full border px-3.5 py-1.5 text-[13px] font-semibold shadow"
            style={{
              borderColor: "var(--border)",
              background: "rgba(10,28,48,0.92)",
              color: "var(--text)",
            }}
          >
            Layers · {layersOn} on
          </button>
          <button
            type="button"
            aria-label={
              fullMode === "off"
                ? "Expand map to full screen"
                : "Exit full screen map"
            }
            aria-pressed={fullMode !== "off"}
            onClick={toggleFullscreen}
            className="rounded-full border px-3.5 py-1.5 text-[13px] font-semibold shadow"
            style={{
              borderColor: fullMode !== "off" ? "var(--accent)" : "var(--border)",
              background: "rgba(10,28,48,0.92)",
              color: "var(--text)",
            }}
          >
            <span className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M4 9 V4 h5 M20 9 V4 h-5 M4 15 v5 h5 M20 15 v5 h-5" /></svg>
              {fullMode === "off" ? "Full screen" : "Exit full screen"}
            </span>
          </button>
          {layersOpen && (
            <div
              className="w-60 rounded-2xl border p-3 shadow-xl"
              style={{ background: "rgba(10,28,48,0.97)", borderColor: "var(--border)" }}
              role="group"
              aria-label="Map layer toggles"
            >
              {LAYER_DEFS.map((d) => (
                <div key={d.key} className="flex items-center gap-2.5 py-1">
                  <span className="flex w-6 justify-center" aria-hidden="true">{d.swatch}</span>
                  <span className="flex-1 text-sm font-medium">{d.label}</span>
                  <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                    {layerCounts[d.key]}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={layers[d.key]}
                    aria-label={`${d.label} layer`}
                    onClick={() => toggleLayer(d.key)}
                    className="relative h-6 w-11 shrink-0 rounded-full transition-colors"
                    style={{ background: layers[d.key] ? "var(--accent)" : "#33506e" }}
                  >
                    <span
                      className="absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all"
                      style={{ left: layers[d.key] ? "22px" : "2px" }}
                    />
                  </button>
                </div>
              ))}
              <div className="mt-2 flex gap-2 border-t pt-2.5" style={{ borderColor: "var(--border)" }}>
                <button
                  type="button"
                  aria-label="Show all layers"
                  onClick={() => setAllLayers(true)}
                  className="flex-1 rounded-full border px-3 py-1 text-[13px] font-semibold"
                  style={{ borderColor: "var(--border)" }}
                >
                  Show all
                </button>
                <button
                  type="button"
                  aria-label="Hide all layers"
                  onClick={() => setAllLayers(false)}
                  className="flex-1 rounded-full border px-3 py-1 text-[13px] font-semibold"
                  style={{ borderColor: "var(--border)" }}
                >
                  Hide all
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* map view switcher — Dark / Satellite / Streets / Terrain */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Map view">
        <span className="text-[12.5px] font-semibold tracking-wide" style={{ color: "var(--dim)" }}>
          View
        </span>
        {BASEMAP_OPTIONS.map((o) => {
          const active = basemap === o.key;
          return (
            <button
              key={o.key}
              type="button"
              aria-label={`Map view ${o.label} — ${o.hint}`}
              aria-pressed={active}
              onClick={() => setBasemap(o.key)}
              className="rounded-full border px-3.5 py-1 text-[13px] font-semibold"
              style={{
                borderColor: active ? "var(--accent)" : "var(--border)",
                background: active ? "var(--accent)" : "var(--surface)",
                color: active ? "#04241f" : "var(--text)",
              }}
            >
              {o.label}
            </button>
          );
        })}
      </div>

      {/* legend = the same switchboard */}
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Map legend and layer shortcuts">
        {LAYER_DEFS.map((d) => (
          <button
            key={d.key}
            type="button"
            aria-label={`Toggle ${d.label} layer`}
            aria-pressed={layers[d.key]}
            onClick={() => toggleLayer(d.key)}
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] font-medium"
            style={{
              borderColor: "var(--border)",
              background: "var(--surface)",
              opacity: layers[d.key] ? 1 : 0.45,
            }}
          >
            <span aria-hidden="true">{d.swatch}</span>
            {d.label} · {layerCounts[d.key]}
          </button>
        ))}
      </div>

      {/* ---------- docked panel: layer tabs swap the panel below the map ---------- */}
      <div
        role="tablist"
        aria-label="Dock panels"
        className="sticky top-0 z-40 mt-6 flex gap-1 rounded-2xl border p-1.5 sm:gap-1.5"
        style={{ background: "var(--space-surface-alt)", borderColor: "var(--border)" }}
      >
        {VIEW_TABS.map((t) => {
          const active = viewTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`tab-${t.key}`}
              aria-selected={active}
              aria-controls={`panel-${t.key}`}
              aria-label={`Show ${t.label} tab`}
              onClick={() => setViewTab(t.key)}
              className="flex flex-1 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-sm font-bold whitespace-nowrap sm:px-4"
              style={{
                background: active ? "var(--accent)" : "transparent",
                color: active ? "#04241f" : "var(--text)",
              }}
            >
              {t.label}
              <span
                className="hidden font-mono text-[11px] font-semibold min-[480px]:inline"
                style={{ color: active ? "#04241f" : "var(--dim)", opacity: active ? 0.75 : 1 }}
              >
                {tabBadges[t.key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* ---------- radio dial panel ---------- */}
      {viewTab === "dial" && (
      <div role="tabpanel" id="panel-dial" aria-labelledby="tab-dial" className="mt-2">
        <SectionCard id="radio">
          {favStations.length > 0 && (
            <div className="mb-4 border-b pb-2" style={{ borderColor: "var(--border)" }}>
              <Kicker color="#fbbf24">★ Favorite stations</Kicker>
              <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
                {favStations.map((s) => renderStationRow(s))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Kicker>The dial · radio</Kicker>
            <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
              {stationsQuery.data
                ? `${stations.length} stations · full catalog · checked ${fmtTime(stationsQuery.data.checkedAt, place.tz)}`
                : "building the catalog…"}
            </span>
          </div>
          <p className="mt-1.5 text-sm" style={{ color: "var(--dim)" }}>
            Every station TuneIn and Radio Browser have for {place.name}, merged
            and deduped by callsign. If a stream fails, the player automatically
            tries the station&apos;s alternate streams before giving up.
          </p>
          {stationsQuery.isPending && (
            <p className="mt-4 text-sm" style={{ color: "var(--dim)" }}>
              Building the dial for {place.name} — gathering every station from
              TuneIn and Radio Browser, this can take a few seconds…
            </p>
          )}
          {stationsQuery.isError && (
            <p className="mt-4 text-sm" style={{ color: "#fca5a5" }}>
              The radio sources didn&apos;t answer. Hit Refresh to try again.
            </p>
          )}
          {stationsQuery.data && stations.length === 0 && (
            <p className="mt-4 text-sm" style={{ color: "var(--dim)" }}>
              Neither TuneIn nor Radio Browser lists stations for {place.name}.
              The dial rebuilds on refresh.
            </p>
          )}
          <ul className="mt-3 divide-y" style={{ borderColor: "var(--border)" }}>
            {stations.map((s) => renderStationRow(s))}
          </ul>
          {player.state.error && (
            <p className="mt-2 text-sm" style={{ color: "#fca5a5" }} role="alert">
              {player.state.error}
            </p>
          )}
          <div className="mt-4 space-y-3 border-t pt-4" style={{ borderColor: "var(--border)" }}>
            <FrontDoor
              kicker="Shortwave & ham · WebSDR"
              color="#fbbf24"
              title="Tune real receivers around the world"
              body="WebSDR's directory lists 120+ volunteer software-defined receivers — pick one near what you want to hear and tune its waterfall in your browser: shortwave broadcasts, ham bands, time signals. The receivers play on websdr.org; there's no embed, by their design."
              href="http://websdr.org/"
              cta="Open WebSDR"
            />
            <FrontDoor
              kicker="Ham repeaters · RepeaterBook"
              color="#fbbf24"
              title={`Repeaters near ${place.name}`}
              body="RepeaterBook is the worldwide amateur repeater directory — frequencies, offsets, tones and modes for the machines around this place, kept current by the ham community. Search it by the town or coordinates above."
              href="https://www.repeaterbook.com"
              cta="Open RepeaterBook"
            />
          </div>
        </SectionCard>
      </div>
      )}

      {/* ---------- weather panel ---------- */}
      {viewTab === "weather" && (
      <div role="tabpanel" id="panel-weather" aria-labelledby="tab-weather" className="mt-2">
        <SectionCard id="weather">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Kicker color="#4ade80">Weather · {place.name}</Kicker>
            <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
              {wx?.weather.source ?? "MET Norway"}
            </span>
          </div>
          {!wx && (
            <p className="mt-3 text-sm" style={{ color: weatherQuery.isError ? "#fca5a5" : "var(--dim)" }}>
              {weatherQuery.isError
                ? "The live sources didn't answer for this place. Hit Refresh to try again."
                : "Fetching the forecast…"}
            </p>
          )}
          {wx && !wx.weather.ok && !wx.weather.observed && wx.weather.periods.length === 0 && (
            <p className="mt-3 text-sm" style={{ color: "var(--dim)" }}>
              The weather service didn&apos;t answer for this place. Refresh to retry.
            </p>
          )}
          {wx?.weather &&
            (wx.weather.current ||
              wx.weather.observed ||
              wx.weather.periods.length > 0 ||
              wx.weather.alerts.length > 0) && (() => {
            const w = wx.weather;
            const obs = w.observed;
            // MET Norway's model feed is the flaky one; when it drops
            // but the NWS station observation landed, the panel still
            // renders — current conditions are synthesized from the
            // observation so every section below has its `cur`.
            const cur = w.current ?? {
              tempC: obs?.tempC ?? 0,
              symbol: "clearsky_day",
              windMs: null,
              windDir: obs?.windDir ?? null,
              gustMs: null,
              humidity: obs?.humidity ?? null,
              pressure: obs?.pressureHpa ?? null,
              precipMm: null,
              precipProb: null,
              feelsLikeC: obs?.feelsLikeC ?? null,
              dewPointC: obs?.dewPointC ?? null,
              cloudPct: null,
              uvIndex: null,
            };
            const nowTemp = obs?.tempC ?? cur.tempC;
            const nowText = obs?.textDescription || symbolLabel(cur.symbol);
            const feels = obs?.feelsLikeC ?? cur.feelsLikeC;
            const dew = obs?.dewPointC ?? cur.dewPointC;
            const hum = obs?.humidity ?? cur.humidity;
            const pres = obs?.pressureHpa ?? cur.pressure;
            const weekMin = Math.min(...w.daily.map((d) => d.minC ?? Infinity));
            const weekMax = Math.max(...w.daily.map((d) => d.maxC ?? -Infinity));
            const weekSpan = Math.max(weekMax - weekMin, 1);
            return (
            <>
              {/* ---- alerts, full text ---- */}
              {w.alerts.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {w.alerts.map((a, i) => (
                    <li
                      key={i}
                      className="rounded-xl border px-3.5 py-3"
                      style={{ borderColor: "#7f1d1d", background: "rgba(127,29,29,0.18)" }}
                    >
                      <p className="text-sm font-bold" style={{ color: "#fca5a5" }}>
                        {a.event}
                        {a.severity ? ` · ${a.severity}` : ""}
                      </p>
                      <p className="mt-0.5 text-sm font-semibold">{a.headline}</p>
                      <p className="mt-1 font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                        {a.areaDesc}
                        {a.onset ? ` · from ${fmtTime(a.onset, place.tz, "datetime")}` : ""}
                        {a.ends ? ` · until ${fmtTime(a.ends, place.tz, "datetime")}` : ""}
                      </p>
                      {a.description && (
                        <div className="mt-2 space-y-2 text-sm leading-relaxed" style={{ color: "var(--text)" }}>
                          {a.description.split(/\n\s*\n/).map((para, pi) => (
                            <p key={pi}>{para.replace(/\s*\n\s*/g, " ")}</p>
                          ))}
                        </div>
                      )}
                      {a.instruction && (
                        <div
                          className="mt-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                          style={{ borderColor: "#7f1d1d", background: "rgba(4,16,31,0.35)" }}
                        >
                          <span className="font-bold" style={{ color: "#fca5a5" }}>
                            What to do:{" "}
                          </span>
                          {a.instruction.replace(/\s*\n\s*/g, " ")}
                        </div>
                      )}
                      {a.senderName && (
                        <p className="mt-1.5 font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                          Issued by {a.senderName}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {/* ---- current conditions, full detail ---- */}
              <div className="mt-4 flex flex-wrap items-end gap-x-5 gap-y-1">
                <span className="text-5xl font-extrabold">{fmtTemp(nowTemp, isUS)}</span>
                <span className="pb-1.5 text-lg font-semibold">{nowText}</span>
                {feels != null && (
                  <span className="pb-2 text-sm" style={{ color: "var(--dim)" }}>
                    Feels like {fmtTemp(feels, isUS)}
                  </span>
                )}
                {w.todayMinC != null && w.todayMaxC != null && (
                  <span className="pb-2 text-sm" style={{ color: "var(--dim)" }}>
                    {w.todayLabel} · low {fmtTemp(w.todayMinC, isUS)} · high{" "}
                    {fmtTemp(w.todayMaxC, isUS)}
                  </span>
                )}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm sm:grid-cols-3">
                <div>
                  <dt style={{ color: "var(--dim)" }}>Wind</dt>
                  <dd className="font-semibold">
                    {obs
                      ? obs.windKt != null
                        ? `${obs.windKt} kt${obs.windDir != null ? ` from ${compass(obs.windDir)} (${Math.round(obs.windDir)}°)` : ""}`
                        : "—"
                      : cur.windMs != null
                        ? `${fmtWind(cur.windMs, isUS)}${cur.windDir != null ? ` from ${compass(cur.windDir)} (${Math.round(cur.windDir)}°)` : ""}`
                        : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Gusts</dt>
                  <dd className="font-semibold">
                    {obs?.gustKt != null
                      ? `${obs.gustKt} kt`
                      : cur.gustMs != null
                        ? fmtWind(cur.gustMs, isUS)
                        : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Humidity</dt>
                  <dd className="font-semibold">
                    {hum != null ? `${Math.round(hum)}%` : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Dew point</dt>
                  <dd className="font-semibold">{fmtTemp(dew, isUS)}</dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Pressure</dt>
                  <dd className="font-semibold">
                    {pres != null ? `${Math.round(pres)} hPa` : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Cloud cover</dt>
                  <dd className="font-semibold">
                    {cur.cloudPct != null ? `${Math.round(cur.cloudPct)}%` : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>UV index</dt>
                  <dd className="font-semibold">
                    {cur.uvIndex != null ? cur.uvIndex.toFixed(1) : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Visibility</dt>
                  <dd className="font-semibold">
                    {obs?.visibilityKm != null
                      ? isUS
                        ? `${(obs.visibilityKm / 1.609).toFixed(1)} mi`
                        : `${obs.visibilityKm.toFixed(1)} km`
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: "var(--dim)" }}>Rain next hour</dt>
                  <dd className="font-semibold">
                    {cur.precipProb != null
                      ? `${Math.round(cur.precipProb)}% chance`
                      : cur.precipMm != null
                        ? `${cur.precipMm} mm`
                        : "—"}
                    {cur.precipProb != null && cur.precipMm != null
                      ? ` · ${cur.precipMm} mm`
                      : ""}
                  </dd>
                </div>
                {w.sun && (
                  <>
                    <div>
                      <dt style={{ color: "var(--dim)" }}>Sunrise</dt>
                      <dd className="font-semibold">{fmtTime(w.sun.sunrise, place.tz)}</dd>
                    </div>
                    <div>
                      <dt style={{ color: "var(--dim)" }}>Sunset</dt>
                      <dd className="font-semibold">{fmtTime(w.sun.sunset, place.tz)}</dd>
                    </div>
                  </>
                )}
              </dl>
              {obs && (
                <p className="mt-2 font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                  Observed at {obs.station} · {fmtTime(obs.time, place.tz, "datetime")}{" "}
                  local — a real station reading, not a model estimate
                </p>
              )}

              {/* ---- written forecast, every period in full ---- */}
              {w.periods.length > 0 && (
                <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
                  <Kicker color="#4ade80">The written forecast · NWS</Kicker>
                  <ul className="mt-3 space-y-3">
                    {w.periods.map((p, i) => (
                      <li
                        key={i}
                        className="rounded-xl border px-3.5 py-3"
                        style={{
                          borderColor: "var(--border)",
                          background: "var(--space-surface-alt)",
                        }}
                      >
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                          <span className="text-[15px] font-bold">{p.name}</span>
                          <span className="font-mono text-[13px] font-semibold" style={{ color: "#4ade80" }}>
                            {p.isDaytime ? "High" : "Low"} {fmtTemp(p.tempC, isUS)}
                          </span>
                          <span className="text-sm font-semibold">{p.shortForecast}</span>
                          {p.precipProb != null && p.precipProb > 0 && (
                            <span className="font-mono text-[12px]" style={{ color: "#7dd3fc" }}>
                              Rain {Math.round(p.precipProb)}%
                            </span>
                          )}
                          <span className="font-mono text-[12px]" style={{ color: "var(--dim)" }}>
                            Wind {p.windSpeed}
                            {p.windDirection ? ` ${p.windDirection}` : ""}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text)" }}>
                          {p.detailedForecast}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* ---- hour by hour ---- */}
              <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
                <Kicker color="#4ade80">Hour by hour · next 24</Kicker>
                <div className="ps-scroll-x mt-3 flex gap-2 overflow-x-auto pb-1" aria-label="Hourly forecast, next 24 hours">
                  {w.hourly.map((h) => (
                    <div
                      key={h.time}
                      className="w-[88px] shrink-0 rounded-xl border px-2 py-2 text-center"
                      style={{ borderColor: "var(--border)", background: "var(--space-surface-alt)" }}
                    >
                      <p className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                        {fmtTime(h.time, place.tz)}
                      </p>
                      <p className="mt-1 text-base font-bold">{fmtTemp(h.tempC, isUS)}</p>
                      <p className="mt-0.5 text-[11px] leading-tight" style={{ color: "var(--dim)" }}>
                        {symbolLabel(h.symbol)}
                      </p>
                      <p className="mt-1 font-mono text-[10px]" style={{ color: "#7dd3fc" }}>
                        {h.precipProb != null && h.precipProb > 0
                          ? `Rain ${Math.round(h.precipProb)}%`
                          : h.precipMm != null && h.precipMm > 0
                            ? `${h.precipMm} mm`
                            : " "}
                      </p>
                      <p className="font-mono text-[10px]" style={{ color: "var(--dim)" }}>
                        {h.windMs != null
                          ? `${fmtWind(h.windMs, isUS)} ${compass(h.windDir)}`
                          : " "}
                      </p>
                      <p className="font-mono text-[10px]" style={{ color: "var(--dim)" }}>
                        {h.humidity != null ? `RH ${Math.round(h.humidity)}%` : " "}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* ---- seven days ---- */}
              <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
                <Kicker color="#4ade80">Seven days</Kicker>
                <ul className="mt-2 divide-y" style={{ borderColor: "var(--border)" }}>
                  {w.daily.map((d) => (
                    <li key={d.date} className="py-2 text-sm" style={{ borderColor: "var(--border)" }}>
                      <div className="flex items-center gap-3">
                        <span className="w-12 shrink-0 font-semibold">{fmtDay(d.date, place.tz)}</span>
                        <span className="min-w-0 flex-1 truncate" style={{ color: "var(--dim)" }}>
                          {symbolLabel(d.symbol)}
                          {d.precipProb != null && d.precipProb > 0
                            ? ` · rain ${Math.round(d.precipProb)}%`
                            : ""}
                          {d.precipMm != null && d.precipMm > 0
                            ? ` · ${d.precipMm} mm`
                            : ""}
                        </span>
                        <span className="shrink-0 font-mono text-[13px]">
                          {fmtTemp(d.minC, isUS)} – {fmtTemp(d.maxC, isUS)}
                        </span>
                      </div>
                      {d.minC != null && d.maxC != null && (
                        <div
                          className="relative mt-1.5 ml-15 h-1.5 rounded-full"
                          style={{ background: "var(--space-surface-alt)" }}
                          aria-hidden="true"
                        >
                          <div
                            className="absolute h-1.5 rounded-full"
                            style={{
                              left: `${((d.minC - weekMin) / weekSpan) * 100}%`,
                              width: `${Math.max(((d.maxC - d.minC) / weekSpan) * 100, 4)}%`,
                              background: "linear-gradient(90deg, #38bdf8, #fbbf24)",
                            }}
                          />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              {/* ---- radar loop controls ---- */}
              <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Kicker color="#4ade80">Radar loop · RainViewer</Kicker>
                  <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                    {radarFrame
                      ? `frame ${Math.min(radarIdx, radarFrames.length - 1) + 1} of ${radarFrames.length} · ${fmtTime(new Date(radarFrame.time * 1000).toISOString(), place.tz)}`
                      : "frames unavailable"}
                  </span>
                </div>
                {radarFrames.length > 1 ? (
                  <>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        aria-label={radarPlaying ? "Pause radar loop" : "Play radar loop"}
                        aria-pressed={radarPlaying}
                        onClick={() => setRadarPlaying((v) => !v)}
                        className="flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold"
                        style={{ background: "var(--accent)", color: "#04241f" }}
                      >
                        {radarPlaying ? "❚❚" : "▶"}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={radarFrames.length - 1}
                        step={1}
                        value={Math.min(radarIdx, radarFrames.length - 1)}
                        aria-label="Scrub radar frames"
                        onChange={(e) => {
                          setRadarIdx(Number(e.target.value));
                          setRadarPlaying(false);
                        }}
                        className="min-w-32 flex-1"
                      />
                      <div className="flex gap-1" role="group" aria-label="Radar loop speed">
                        {(
                          [
                            { label: "Slow", ms: 1500 },
                            { label: "Normal", ms: 900 },
                            { label: "Fast", ms: 450 },
                          ] as const
                        ).map((s) => (
                          <button
                            key={s.label}
                            type="button"
                            aria-label={`Radar speed ${s.label}`}
                            aria-pressed={radarDelay === s.ms}
                            onClick={() => setRadarDelay(s.ms)}
                            className="rounded-full border px-3 py-1 text-[12.5px] font-semibold"
                            style={{
                              borderColor: radarDelay === s.ms ? "var(--accent)" : "var(--border)",
                              background: radarDelay === s.ms ? "var(--accent)" : "var(--surface)",
                              color: radarDelay === s.ms ? "#04241f" : "var(--text)",
                            }}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="mt-2 text-sm" style={{ color: "var(--dim)" }}>
                      {layers.radar
                        ? "The loop plays on the map above — past frames plus the short-term nowcast."
                        : "The radar layer is off."}{" "}
                      {!layers.radar && (
                        <button
                          type="button"
                          aria-label="Show radar layer on the map"
                          onClick={() => toggleLayer("radar")}
                          className="font-semibold underline"
                          style={{ color: "var(--accent)" }}
                        >
                          Show it on the map
                        </button>
                      )}
                    </p>
                  </>
                ) : (
                  <p className="mt-2 text-sm" style={{ color: "var(--dim)" }}>
                    {radarQuery.isError ? (
                      <>
                        Radar frames didn&apos;t load, so there&apos;s no radar on
                        the map right now.{" "}
                        <button
                          type="button"
                          aria-label="Retry radar frames"
                          onClick={() => void radarQuery.refetch()}
                          className="font-semibold underline"
                          style={{ color: "var(--accent)" }}
                        >
                          Retry
                        </button>
                      </>
                    ) : (
                      "Radar frames are loading — the loop appears on the map as soon as they arrive."
                    )}
                  </p>
                )}
              </div>

              {place.countryCode === "US" && (
                <div className="mt-4">
                  {place.key === "el-paso" ? (
                    <FrontDoor
                      kicker="NOAA Weather Radio · WXK-25"
                      color="#4ade80"
                      title={`WXK-25 · 162.475 MHz — ${EL_PASO_EXTRAS.nwr.name}`}
                      body={`${EL_PASO_EXTRAS.nwr.detail} ${EL_PASO_EXTRAS.nwr.spanish}. NOAA Weather Radio is a VHF broadcast, not an internet stream — the WXRadio directory lists the transmitters and online relays carrying it.`}
                      href={EL_PASO_EXTRAS.nwr.url}
                      cta="Open WXRadio"
                    />
                  ) : (
                    <FrontDoor
                      kicker="NOAA Weather Radio"
                      color="#4ade80"
                      title={`Weather radio for ${place.region || place.name}`}
                      body="NOAA Weather Radio is the 162 MHz all-hazards broadcast network — forecasts, warnings and alerts around the clock. It's a VHF broadcast, not an internet stream; the WXRadio directory lists this state's transmitters and the online relays carrying them."
                      href={nwrDirectoryUrl(place.region)}
                      cta="Open WXRadio"
                    />
                  )}
                </div>
              )}

              <p className="mt-4 font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                Forecast: MET Norway · Written forecast, station observations &
                alerts: NWS (US places) · Radar: RainViewer, animated on the map
              </p>
            </>
            );
          })()}
        </SectionCard>
      </div>
      )}

      {/* ---------- airport panel ---------- */}
      {viewTab === "airport" && (
      <div role="tabpanel" id="panel-airport" aria-labelledby="tab-airport" className="mt-2">
        <SectionCard id="airport">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Kicker color="#38bdf8">Airport · live observation</Kicker>
            <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
              aviationweather.gov
            </span>
          </div>
          {!gnd && (
            <p className="mt-3 text-sm" style={{ color: groundQuery.isError ? "#fca5a5" : "var(--dim)" }}>
              {groundQuery.isError
                ? "The live sources didn't answer for this place. Hit Refresh to try again."
                : "Finding the nearest airfield…"}
            </p>
          )}
          {gnd && !gnd.airport && (
            <>
              <p className="mt-3 text-sm" style={{ color: "var(--dim)" }}>
                No METAR-reporting airport found near {place.name}.
              </p>
              {place.airportIcao && (
                <div
                  className="mt-3 rounded-xl border px-3.5 py-3"
                  style={{ borderColor: "var(--border)", background: "var(--space-surface-alt)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Kicker color="#38bdf8">Tower comms · LiveATC</Kicker>
                    <a
                      href={`https://www.liveatc.net/search/?icao=${place.airportIcao.toLowerCase()}`}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-full px-3.5 py-1.5 text-[13px] font-bold"
                      style={{ background: "#38bdf8", color: "#082f45" }}
                    >
                      Listen to {place.airportIcao} tower ↗
                    </a>
                  </div>
                  <p className="mt-1.5 text-sm" style={{ color: "var(--dim)" }}>
                    Live tower, ground and approach audio for {place.name}&apos;s airport,
                    streamed by LiveATC&apos;s volunteer receivers. It plays on
                    LiveATC&apos;s own page — their terms don&apos;t allow embedding the
                    audio here.
                  </p>
                </div>
              )}
            </>
          )}
          {gnd?.airport && (
            <>
              <div className="mt-2.5 flex flex-wrap items-center gap-3">
                <span
                  className="flex h-11 w-11 items-center justify-center rounded-[10px]"
                  style={{ background: "#38bdf8" }}
                  aria-hidden="true"
                >
                  <svg viewBox="0 0 26 26" width="26" height="26"><path d="M10 21 L11.2 11 L14.8 11 L16 21 Z" fill="#082f45" /><rect x="9" y="6.5" width="8" height="4" rx="1" fill="#082f45" /><line x1="13" y1="6.5" x2="13" y2="3.5" stroke="#082f45" strokeWidth="1.4" /></svg>
                </span>
                <div>
                  <p className="text-xl font-bold leading-tight">
                    {gnd.airport.icao} · {gnd.airport.name}
                  </p>
                  <p className="text-sm" style={{ color: "var(--dim)" }}>
                    {gnd.airport.distanceKm} km from {place.name}
                    {gnd.airport.metar?.fltCat ? ` · flight category ${gnd.airport.metar.fltCat}` : ""}
                  </p>
                </div>
              </div>
              {gnd.airport.metar ? (
                <>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-4">
                    <div>
                      <dt style={{ color: "var(--dim)" }}>Temp / dewpoint</dt>
                      <dd className="font-semibold">
                        {fmtTemp(gnd.airport.metar.tempC, isUS)} / {fmtTemp(gnd.airport.metar.dewpC, isUS)}
                      </dd>
                    </div>
                    <div>
                      <dt style={{ color: "var(--dim)" }}>Wind</dt>
                      <dd className="font-semibold">
                        {gnd.airport.metar.windDir != null && gnd.airport.metar.windKt != null
                          ? `${String(gnd.airport.metar.windDir).padStart(3, "0")}° at ${gnd.airport.metar.windKt} kt`
                          : "Calm / variable"}
                      </dd>
                    </div>
                    <div>
                      <dt style={{ color: "var(--dim)" }}>Visibility</dt>
                      <dd className="font-semibold">{gnd.airport.metar.visib ?? "—"} sm</dd>
                    </div>
                    <div>
                      <dt style={{ color: "var(--dim)" }}>Sky</dt>
                      <dd className="font-semibold">{gnd.airport.metar.cover ?? "—"}</dd>
                    </div>
                  </dl>
                  <p className="mt-3 overflow-x-auto rounded-lg px-3 py-2 font-mono text-[12px] whitespace-nowrap" style={{ background: "var(--space-surface-alt)", color: "var(--dim)" }}>
                    {gnd.airport.metar.raw}
                  </p>
                  <p className="mt-1.5 font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                    Observed {fmtTime(gnd.airport.metar.obsTime, place.tz, "datetime")} local
                  </p>
                </>
              ) : (
                <p className="mt-3 text-sm" style={{ color: "var(--dim)" }}>
                  No recent observation on file for {gnd.airport.icao}.
                </p>
              )}
              <div
                className="mt-4 rounded-xl border px-3.5 py-3"
                style={{ borderColor: "var(--border)", background: "var(--space-surface-alt)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Kicker color="#38bdf8">Tower comms · LiveATC</Kicker>
                  <a
                    href={`https://www.liveatc.net/search/?icao=${gnd.airport.icao.toLowerCase()}`}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-full px-3.5 py-1.5 text-[13px] font-bold"
                    style={{ background: "#38bdf8", color: "#082f45" }}
                  >
                    Listen to {gnd.airport.icao} tower ↗
                  </a>
                </div>
                <p className="mt-1.5 text-sm" style={{ color: "var(--dim)" }}>
                  Live tower, ground and approach audio for {gnd.airport.name}, streamed
                  by LiveATC&apos;s volunteer receivers. It plays on LiveATC&apos;s own
                  page — their terms don&apos;t allow embedding the audio here. If this
                  airport has no volunteer feed, LiveATC&apos;s page will show none.
                </p>
              </div>
              {place.key === "el-paso" && (
                <div className="mt-4 space-y-3 border-t pt-4" style={{ borderColor: "var(--border)" }}>
                  <div>
                    <Kicker color="#38bdf8">KELP tower frequencies · FAA data</Kicker>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {EL_PASO_EXTRAS.towerFreqs.map((f) => (
                        <span
                          key={f.label}
                          className="rounded-full border px-3 py-1 font-mono text-[12.5px]"
                          style={{ borderColor: "var(--border)", background: "var(--space-surface-alt)" }}
                        >
                          {f.label} {f.freq}
                        </span>
                      ))}
                      <a
                        href={EL_PASO_EXTRAS.airnavUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-full border px-3 py-1 text-[12.5px] font-semibold"
                        style={{ borderColor: "var(--border)", color: "#7dd3fc" }}
                      >
                        AirNav: KELP ↗
                      </a>
                    </div>
                  </div>
                  <div
                    className="rounded-xl border px-3.5 py-3"
                    style={{ borderColor: "var(--border)", background: "var(--space-surface-alt)" }}
                  >
                    <p className="text-sm font-bold">
                      {EL_PASO_EXTRAS.nwr.callsign} · {EL_PASO_EXTRAS.nwr.freq} MHz — {EL_PASO_EXTRAS.nwr.name}
                    </p>
                    <p className="mt-0.5 text-sm" style={{ color: "var(--dim)" }}>
                      {EL_PASO_EXTRAS.nwr.detail} {EL_PASO_EXTRAS.nwr.spanish}. NOAA
                      Weather Radio is a broadcast, not an internet stream — it links
                      out to the{" "}
                      <a href={EL_PASO_EXTRAS.nwr.url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc" }}>
                        WXRadio directory
                      </a>
                      .
                    </p>
                  </div>
                </div>
              )}
            </>
          )}
        </SectionCard>
      </div>
      )}

      {/* ---------- sky panel ---------- */}
      {viewTab === "sky" && (
      <div role="tabpanel" id="panel-sky" aria-labelledby="tab-sky" className="mt-2">
        <SectionCard id="sky">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Kicker color="#fbbf24">The sky · satellites</Kicker>
            <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
              AMSAT TLEs · propagated live
            </span>
          </div>
          {!skyD && (
            <p className="mt-3 text-sm" style={{ color: skyQuery.isError ? "#fca5a5" : "var(--dim)" }}>
              {skyQuery.isError
                ? "The live sources didn't answer for this place. Hit Refresh to try again."
                : "Propagating orbits…"}
            </p>
          )}
          {skyD?.sky.iss && (
            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
              <p className="text-lg font-bold">
                <span style={{ color: "#fbbf24" }}>◆</span> ISS is {skyD.sky.iss.distanceKm.toLocaleString()} km away
              </p>
              <p className="text-sm" style={{ color: "var(--dim)" }}>
                Altitude {skyD.sky.iss.altKm} km · {skyD.sky.iss.velocityKmh.toLocaleString()} km/h ·
                over {skyD.sky.iss.lat.toFixed(1)}°, {skyD.sky.iss.lon.toFixed(1)}°
              </p>
            </div>
          )}
          {skyD && skyD.sky.passes.length > 0 ? (
            <ul className="mt-3 divide-y" style={{ borderColor: "var(--border)" }}>
              {skyD.sky.passes.map((p, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm" style={{ borderColor: "var(--border)" }}>
                  <span className="font-bold">{p.sat}</span>
                  <span style={{ color: "#fbbf24" }} className="font-mono text-[12px] font-semibold">
                    {timeUntil(p.rise)}
                  </span>
                  <span style={{ color: "var(--dim)" }}>
                    Rises {fmtTime(p.rise, place.tz)} · peaks {p.maxEl}° at {fmtTime(p.peak, place.tz)} ·
                    sets {fmtTime(p.set, place.tz)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            skyD && (
              <p className="mt-3 text-sm" style={{ color: "var(--dim)" }}>
                No satellite passes above 10° in the next 36 hours for {place.name}.
              </p>
            )
          )}
          {skyD && (
            <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Kicker color="#7dd3fc">Aircraft overhead · ADS-B live</Kicker>
                <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
                  {skyD.aircraft.ok ? `${skyD.aircraft.count} within 60 nm` : "feed quiet"}
                </span>
              </div>
              {skyD.aircraft.list.length === 0 ? (
                <p className="mt-2 text-sm" style={{ color: "var(--dim)" }}>
                  No transponders reporting over {place.name} right now — they&apos;re also on the map above.
                </p>
              ) : (
                <ul className="mt-2 divide-y" style={{ borderColor: "var(--border)" }}>
                  {skyD.aircraft.list.slice(0, 12).map((a) => (
                    <li key={a.hex} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 text-sm" style={{ borderColor: "var(--border)" }}>
                      <span className="font-bold">{a.callsign || a.hex}</span>
                      <span style={{ color: "var(--dim)" }}>
                        {a.type || "Aircraft"} ·{" "}
                        {a.ground
                          ? "on the ground"
                          : a.altFt != null
                            ? `${a.altFt.toLocaleString()} ft`
                            : "altitude unknown"}
                        {a.speedKt != null ? ` · ${a.speedKt} kt` : ""}
                        {a.track != null ? ` · heading ${Math.round(a.track)}°` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {skyD.aircraft.list.length > 12 && (
                <p className="mt-1.5 text-sm" style={{ color: "var(--dim)" }}>
                  + {skyD.aircraft.list.length - 12} more on the map above.
                </p>
              )}
            </div>
          )}
        </SectionCard>
      </div>
      )}

      {/* ---------- earth panel ---------- */}
      {viewTab === "earth" && (
      <div role="tabpanel" id="panel-earth" aria-labelledby="tab-earth" className="mt-2">
        <SectionCard id="earth">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Kicker color="#fb923c">The ground · earth signals</Kicker>
            <span className="font-mono text-[11px]" style={{ color: "var(--dim)" }}>
              USGS · NOAA SWPC
            </span>
          </div>
          {skyD?.sky.kp != null && skyD && (
            <p className="mt-3 text-lg font-bold">
              Planetary Kp index {skyD.sky.kp.toFixed(1)}
              <span className="ml-2 text-sm font-medium" style={{ color: "var(--dim)" }}>
                {skyD.sky.kp < 3
                  ? "Geomagnetically quiet — good radio conditions"
                  : skyD.sky.kp < 5
                    ? "Unsettled geomagnetic field"
                    : "Storm conditions — aurora possible, HF radio disturbed"}
              </span>
            </p>
          )}
          {!skyD && !gnd && (
            <p className="mt-3 text-sm" style={{ color: skyQuery.isError && groundQuery.isError ? "#fca5a5" : "var(--dim)" }}>
              {skyQuery.isError && groundQuery.isError
                ? "The live sources didn't answer for this place. Hit Refresh to try again."
                : "Listening to the ground…"}
            </p>
          )}
          {gnd && gnd.quakes.length === 0 && (
            <p className="mt-3 text-sm" style={{ color: "var(--dim)" }}>
              No earthquakes M1+ within 500 km recently. Quiet ground under {place.name}.
            </p>
          )}
          {gnd && gnd.quakes.length > 0 && (
            <ul className="mt-3 divide-y" style={{ borderColor: "var(--border)" }}>
              {gnd.quakes.map((q, i) => (
                <li key={i} className="flex items-center gap-3 py-2 text-sm" style={{ borderColor: "var(--border)" }}>
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-mono text-[12px] font-bold"
                    style={{
                      background: "rgba(251,146,60,0.16)",
                      color: "#fb923c",
                      border: "1px solid rgba(251,146,60,0.45)",
                    }}
                  >
                    {q.mag != null ? q.mag.toFixed(1) : "?"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <a href={q.url} target="_blank" rel="noreferrer" className="block truncate font-semibold">
                      {q.place}
                    </a>
                    <p style={{ color: "var(--dim)" }}>
                      {q.distanceKm} km away · {fmtTime(q.time, place.tz, "datetime")}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 space-y-3 border-t pt-4" style={{ borderColor: "var(--border)" }}>
            <FrontDoor
              kicker="APRS · live map"
              color="#fb923c"
              title={`Packet radio around ${place.name}`}
              body="aprs.fi plots the live APRS network — ham stations, vehicles, weather stations and balloons reporting their positions by packet radio — centered on this place. The map is aprs.fi's own; it opens there, live."
              href={`https://aprs.fi/#!lat=${place.lat.toFixed(4)}&lng=${place.lon.toFixed(4)}`}
              cta="Open the APRS map"
            />
            <FrontDoor
              kicker="Meshtastic · mesh map"
              color="#fb923c"
              title="LoRa mesh nodes near here"
              body="The official Meshtastic map shows the public LoRa mesh — off-grid text-and-position nodes that chose to report to it — so you can see whether there's a mesh alive around this place. Nodes only appear if their owners turned map reporting on."
              href="https://map.meshtastic.org/"
              cta="Open the mesh map"
            />
          </div>
        </SectionCard>
      </div>
      )}

      <p className="mt-6 text-center font-mono text-[11px] leading-relaxed" style={{ color: "var(--dim)" }}>
        Sources: TuneIn · Radio Browser · adsb.lol · MET Norway · NWS ·
        aviationweather.gov · LiveATC · WXRadio · aprs.fi · Meshtastic · WebSDR ·
        RepeaterBook · USGS · NOAA SWPC · AMSAT · RainViewer · Esri
      </p>

      {/* ---------- player bar ---------- */}
      {player.state.station && (
        <div
          className="fixed inset-x-0 bottom-0 z-[1000] border-t px-4 py-3"
          style={{
            background: "rgba(6,20,38,0.97)",
            borderColor: "var(--border)",
            paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
          }}
          role="region"
          aria-label="Now playing"
        >
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <button
              type="button"
              aria-label={player.state.playing ? `Pause ${player.state.station.name}` : `Play ${player.state.station.name}`}
              onClick={() => player.state.station && player.toggle(player.state.station)}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg font-bold"
              style={{ background: "var(--accent)", color: "#04241f" }}
            >
              {player.state.playing ? "❚❚" : player.state.connecting ? "…" : "▶"}
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-bold">
                <span className="mr-2 font-mono text-[10px] font-bold tracking-widest" style={{ color: player.state.playing ? "#f87171" : "#fbbf24" }}>
                  {player.state.playing
                    ? "● LIVE"
                    : player.state.connecting
                      ? `STREAM ${player.state.streamIndex + 1}/${player.state.station.streams.length}`
                      : "❚❚ PAUSED"}
                </span>
                {player.state.station.name}
              </p>
              <p className="truncate text-[13px]" style={{ color: "var(--dim)" }}>
                {[player.state.station.freq, player.state.station.sources.join(" · "), place.name]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <button
              type="button"
              aria-label="Stop playback"
              onClick={player.stop}
              className="rounded-full border px-3.5 py-1.5 text-sm font-bold"
              style={{ borderColor: "var(--border)" }}
            >
              × Stop
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
