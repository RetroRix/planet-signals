// Leaflet map with Planet Signals' own icon language:
//   aircraft — top-down plane glyph rotated to its real track (dim on ground)
//   ISS      — gold diamond with solar panels
//   place    — teal pin
//   airport  — sky-blue square with a control tower
//   station  — teal broadcast dot (KTEP in El Paso gets the amber mast badge)
//   quakes   — orange rings sized by magnitude
// Basemaps are Esri ArcGIS Online tile services — real tiles that need
// no API key, switchable from the map console's View control:
//   dark      — World Dark Gray Canvas (the original night chart)
//   satellite — World Imagery + the transparent World Boundaries and
//               Places reference layer, so labels stay readable over
//               the aerial photos
//   streets   — World Street Map
//   terrain   — World Topo Map
// Every service was verified 2026-12-04 by fetching live tiles over
// El Paso and viewing them (satellite shows the city from above; the
// reference layer is a transparent PNG carrying the El Paso / Juárez
// labels). (CARTO's basemaps CDN now answers every tile request with an
// "API KEY REQUIRED" placeholder image, verified 2026-12-04 by fetching
// live tiles; that is why it was replaced.)
// Radar is a RainViewer tile overlay. RainViewer serves REAL radar
// tiles only up to zoom 7 — verified 2026-12-04 by fetching tiles:
// at zoom 8 and above, every tile (256px and 512px, every color
// scheme) is a placeholder image reading "Zoom Level Not Supported".
// The fix is the tile-size pairing: 512px tiles with tileSize 512 +
// zoomOffset -1 make the requested tile zoom one less than the map
// zoom, and maxNativeZoom 8 caps the grid there, so the requested
// zoom never exceeds 7 and Leaflet upscales the native tiles at
// deeper map zooms instead of ever asking for the placeholder.

import { useEffect, useRef } from "react";
import L from "leaflet";
// Leaflet's stylesheet is imported by src/theme.css in this port
// (the standalone build has no JS-side CSS pipeline).
import type { BasemapKey, LayerState, Place } from "./places";

export type MapAircraft = {
  hex: string;
  callsign: string;
  type: string;
  lat: number;
  lon: number;
  track: number | null;
  altFt: number | null;
  ground: boolean;
  speedKt: number | null;
};

export type MapStation = {
  name: string;
  callsign: string | null;
  lat: number | null;
  lon: number | null;
};

export type MapViewProps = {
  place: Place;
  aircraft: MapAircraft[];
  iss: { lat: number; lon: number } | null;
  airport: { icao: string; name: string; lat: number; lon: number } | null;
  stations: MapStation[];
  quakes: { mag: number | null; place: string; time: string; lat: number; lon: number }[];
  layers: LayerState;
  radar: { host: string; path: string | null } | null;
  basemap: BasemapKey;
  pickMode: boolean;
  onPick: (lat: number, lon: number) => void;
};

// Basemap tile stacks, bottom first. zIndex keeps every basemap under
// the radar overlay (zIndex 5) and the marker panes; the satellite
// reference layer sits above the imagery so its labels read over the
// photos but still under the radar.
type BasemapLayerDef = {
  url: string;
  attribution: string;
  maxNativeZoom: number;
  zIndex: number;
};

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";

const BASEMAPS: Record<BasemapKey, BasemapLayerDef[]> = {
  dark: [
    {
      url: `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
      attribution:
        "Esri, DeLorme, NAVTEQ, TomTom, Intermap, iPC, USGS, FAO, NPS, NRCAN, GeoBase, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), and the GIS User Community",
      maxNativeZoom: 16,
      zIndex: 1,
    },
  ],
  satellite: [
    {
      url: `${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
      attribution: "Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      maxNativeZoom: 18,
      zIndex: 1,
    },
    {
      url: `${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`,
      attribution: "Esri, HERE, Garmin, and the GIS User Community",
      maxNativeZoom: 18,
      zIndex: 2,
    },
  ],
  streets: [
    {
      url: `${ESRI}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`,
      attribution:
        "Esri, HERE, Garmin, OpenStreetMap contributors, and the GIS User Community",
      maxNativeZoom: 18,
      zIndex: 1,
    },
  ],
  terrain: [
    {
      url: `${ESRI}/World_Topo_Map/MapServer/tile/{z}/{y}/{x}`,
      attribution: "Esri, USGS, NOAA, and the GIS User Community",
      maxNativeZoom: 18,
      zIndex: 1,
    },
  ],
};

function basemapLayers(key: BasemapKey): L.TileLayer[] {
  return BASEMAPS[key].map((d) =>
    L.tileLayer(d.url, {
      attribution: d.attribution,
      maxNativeZoom: d.maxNativeZoom,
      maxZoom: 18,
      zIndex: d.zIndex,
    }),
  );
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const PLANE_PATH =
  "M12 1.8 L14.1 8.6 L21 12.6 L21 14.6 L14.1 13.2 L14.1 17.8 L16.6 19.9 L16.6 21.6 L12 20.7 L7.4 21.6 L7.4 19.9 L9.9 17.8 L9.9 13.2 L3 14.6 L3 12.6 L9.9 8.6 Z";

function planeIcon(a: MapAircraft): L.DivIcon {
  const rot = a.track ?? 0;
  const fill = a.ground ? "#5b7a8c" : "#e8f6ff";
  const stroke = a.ground ? "#33505f" : "#0b2a3f";
  return L.divIcon({
    className: "ps-marker",
    html: `<div class="ps-plane" style="transform: rotate(${rot}deg)"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="${PLANE_PATH}" fill="${fill}" stroke="${stroke}" stroke-width="1"/></svg></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

function issIcon(): L.DivIcon {
  return L.divIcon({
    className: "ps-marker",
    html: `<div class="ps-iss"><svg viewBox="0 0 36 20" width="36" height="20" aria-hidden="true"><rect x="1" y="7" width="9" height="6" fill="#fbbf24" opacity="0.85"/><rect x="26" y="7" width="9" height="6" fill="#fbbf24" opacity="0.85"/><rect x="13" y="4" width="10" height="12" rx="2" transform="rotate(45 18 10)" fill="#fbbf24" stroke="#7c5a03" stroke-width="1"/></svg></div>`,
    iconSize: [36, 20],
    iconAnchor: [18, 10],
  });
}

function placeIcon(): L.DivIcon {
  return L.divIcon({
    className: "ps-marker",
    html: `<div class="ps-pin"><svg viewBox="0 0 24 30" width="24" height="30" aria-hidden="true"><path d="M12 29 C12 29 2 19.5 2 11.5 C2 5.7 6.5 1.5 12 1.5 C17.5 1.5 22 5.7 22 11.5 C22 19.5 12 29 12 29 Z" fill="#2dd4bf" stroke="#063a33" stroke-width="1.5"/><circle cx="12" cy="11.5" r="4.2" fill="#04241f"/></svg></div>`,
    iconSize: [24, 30],
    iconAnchor: [12, 28],
  });
}

function airportIcon(): L.DivIcon {
  return L.divIcon({
    className: "ps-marker",
    html: `<div class="ps-airport"><svg viewBox="0 0 26 26" width="26" height="26" aria-hidden="true"><rect x="1.5" y="1.5" width="23" height="23" rx="5" fill="#38bdf8" stroke="#0b3a52" stroke-width="1.5"/><path d="M10 21 L11.2 11 L14.8 11 L16 21 Z" fill="#eaf7ff"/><rect x="9" y="6.5" width="8" height="4" rx="1" fill="#eaf7ff"/><line x1="13" y1="6.5" x2="13" y2="3.5" stroke="#eaf7ff" stroke-width="1.4"/></svg></div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

function stationIcon(amber: boolean): L.DivIcon {
  const c = amber ? "#f59e0b" : "#2dd4bf";
  const dark = amber ? "#4a2f02" : "#063a33";
  return L.divIcon({
    className: "ps-marker",
    html: `<div class="ps-station"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6.5 6.5 A8 8 0 0 0 6.5 17.5 M17.5 6.5 A8 8 0 0 1 17.5 17.5 M9 9 A4.5 4.5 0 0 0 9 15 M15 9 A4.5 4.5 0 0 1 15 15" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="2.6" fill="${c}" stroke="${dark}" stroke-width="1"/></svg></div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

export function MapView(props: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const groupsRef = useRef<Record<string, L.LayerGroup>>({});
  const radarRef = useRef<L.TileLayer | null>(null);
  const baseLayersRef = useRef<L.TileLayer[]>([]);
  const propsRef = useRef(props);
  propsRef.current = props;
  const lastPlaceKey = useRef<string>("");

  // Init once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const p = propsRef.current.place;
    const map = L.map(containerRef.current, {
      center: [p.lat, p.lon],
      zoom: 10,
      maxZoom: 18,
      zoomControl: true,
      attributionControl: true,
    });
    baseLayersRef.current = basemapLayers(propsRef.current.basemap);
    for (const l of baseLayersRef.current) l.addTo(map);
    const groups: Record<string, L.LayerGroup> = {};
    for (const k of ["places", "aircraft", "iss", "stations", "airport", "quakes"]) {
      groups[k] = L.layerGroup().addTo(map);
    }
    groupsRef.current = groups;
    mapRef.current = map;
    lastPlaceKey.current = p.key;
    map.on("click", (e: L.LeafletMouseEvent) => {
      if (propsRef.current.pickMode) {
        propsRef.current.onPick(e.latlng.lat, e.latlng.lng);
      }
    });
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fly to the place when it changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lastPlaceKey.current !== props.place.key) {
      lastPlaceKey.current = props.place.key;
      map.flyTo([props.place.lat, props.place.lon], Math.max(map.getZoom(), 10), {
        duration: 0.8,
      });
    }
  }, [props.place]);

  // Basemap view swap: tear down the old tile stack, add the new one.
  // The radar layer and marker groups are separate layers and stay put.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const l of baseLayersRef.current) map.removeLayer(l);
    baseLayersRef.current = basemapLayers(props.basemap);
    for (const l of baseLayersRef.current) l.addTo(map);
  }, [props.basemap]);

  // Radar overlay. Frame changes (the animation loop) swap the tile
  // URL in place so tiles stream in without tearing the layer down.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!props.layers.radar || !props.radar?.path) {
      if (radarRef.current) {
        map.removeLayer(radarRef.current);
        radarRef.current = null;
      }
      return;
    }
    const url = `${props.radar.host}${props.radar.path}/512/{z}/{x}/{y}/2/1_1.png`;
    if (radarRef.current) {
      radarRef.current.setUrl(url);
    } else {
      radarRef.current = L.tileLayer(url, {
        opacity: 0.68,
        tileSize: 512,
        zoomOffset: -1,
        maxNativeZoom: 8,
        zIndex: 5,
      }).addTo(map);
    }
  }, [props.radar, props.layers.radar]);

  // Marker layers.
  useEffect(() => {
    const groups = groupsRef.current;
    const gPlaces = groups["places"];
    const gAircraft = groups["aircraft"];
    const gIss = groups["iss"];
    const gStations = groups["stations"];
    const gAirport = groups["airport"];
    const gQuakes = groups["quakes"];
    if (!gPlaces || !gAircraft || !gIss || !gStations || !gAirport || !gQuakes) return;
    for (const k of Object.keys(groups)) groups[k]?.clearLayers();
    const { place, layers } = props;

    if (layers.places) {
      L.marker([place.lat, place.lon], { icon: placeIcon() })
        .bindPopup(
          `<strong>${esc(place.name)}</strong>${place.region ? `<br/>${esc(place.region)}` : ""}${place.country ? ` · ${esc(place.country)}` : ""}`,
        )
        .addTo(gPlaces);
    }
    if (layers.aircraft) {
      for (const a of props.aircraft) {
        const alt = a.ground
          ? "On the ground"
          : a.altFt != null
            ? `${a.altFt.toLocaleString()} ft`
            : "Altitude unknown";
        const spd = a.speedKt != null ? ` · ${a.speedKt} kt` : "";
        L.marker([a.lat, a.lon], { icon: planeIcon(a) })
          .bindPopup(
            `<strong>${esc(a.callsign)}</strong><br/>${esc(a.type || "Aircraft")} · ${alt}${spd}${a.track != null ? `<br/>Heading ${Math.round(a.track)}°` : ""}`,
          )
          .addTo(gAircraft);
      }
    }
    if (layers.iss && props.iss) {
      L.marker([props.iss.lat, props.iss.lon], { icon: issIcon() })
        .bindPopup(`<strong>ISS</strong><br/>International Space Station, live position`)
        .addTo(gIss);
    }
    if (layers.airport && props.airport) {
      L.marker([props.airport.lat, props.airport.lon], {
        icon: airportIcon(),
      })
        .bindPopup(
          `<strong>${esc(props.airport.icao)}</strong><br/>${esc(props.airport.name)}`,
        )
        .addTo(gAirport);
    }
    if (layers.stations) {
      for (const s of props.stations) {
        if (s.lat == null || s.lon == null) continue;
        const amber = s.callsign === "KTEP";
        L.marker([s.lat, s.lon], { icon: stationIcon(amber) })
          .bindPopup(`<strong>${esc(s.name)}</strong><br/>Radio station`)
          .addTo(gStations);
      }
    }
    if (layers.quakes) {
      for (const q of props.quakes) {
        L.circleMarker([q.lat, q.lon], {
          radius: Math.max(4, (q.mag ?? 1) * 2.4),
          color: "#fb923c",
          weight: 1.5,
          fillColor: "#fb923c",
          fillOpacity: 0.35,
        })
          .bindPopup(
            `<strong>M${q.mag ?? "?"} earthquake</strong><br/>${esc(q.place)}`,
          )
          .addTo(gQuakes);
      }
    }
  }, [
    props.place,
    props.aircraft,
    props.iss,
    props.airport,
    props.stations,
    props.quakes,
    props.layers,
  ]);

  // Pick-mode cursor.
  useEffect(() => {
    const el = containerRef.current;
    if (el) el.style.cursor = props.pickMode ? "crosshair" : "";
  }, [props.pickMode]);

  // Keep Leaflet's tile grid matched to the box when it resizes
  // without the page reflowing — entering/leaving fullscreen (native
  // or the fixed-overlay fallback) changes the map's height, and
  // Leaflet only re-tiles on invalidateSize.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        mapRef.current?.invalidateSize();
      });
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="ps-map"
      role="application"
      aria-label={
        props.pickMode
          ? "Map — tap anywhere to load that place"
          : "Live map — drag to explore, pinch or scroll to zoom, tap a pin"
      }
    />
  );
}
