import maplibregl from "@/providers/maplibre";
import { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState, useReducer, forwardRef, useImperativeHandle } from "react";

import type { AtlasGlobeHandle } from "@/surfaces/atlas/atlas-world";
import { atlasViewportInsets } from "@/surfaces/atlas/atlas-region-camera";
import type { RouteRegion } from "@/data/route-regions";
import type { RoutePoint, RouteSummary } from "@/domain/route";
import { initialRegionalFallbackState, reduceRegionalFallback } from "../regional-fallback-state";

const ROUTE_THREAD_STYLE = {
  marker: "#30343b",
  color: "#667078",
  halo: "#ffffff",
};

const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const LOAD_TIMEOUT_MS = 10_000;

export interface RegionalRouteBounds {
  west: number;
  east: number;
  south: number;
  north: number;
  centerLng: number;
  spanLng: number;
}

type RegionalRouteBoundsInput = Omit<RegionalRouteBounds, "spanLng"> & {
  spanLng?: number;
  longitudeSpan?: number;
};
type ProjectedPoint = { x: number; y: number };

export function unwrapLongitudeAroundCenter(lng: number, centerLng: number) {
  const offset = ((lng - centerLng + 180) % 360 + 360) % 360 - 180;
  return centerLng + offset;
}

function validRecordedTrace(route: RouteSummary) {
  return (
    route.replay.geometryStatus === "ready" &&
    route.trace.length >= 2 &&
    route.trace.every(
      (point) =>
        Number.isFinite(point.lat) &&
        Number.isFinite(point.lng) &&
        point.lat >= -90 &&
        point.lat <= 90 &&
        point.lng >= -180 &&
        point.lng <= 180,
    )
  );
}

function unwrappedTrace(trace: RoutePoint[], centerLng: number) {
  return trace.map((point) => [
    unwrapLongitudeAroundCenter(point.lng, centerLng),
    point.lat,
  ]);
}

function validBounds(region: RouteRegion): RegionalRouteBounds | undefined {
  const bounds = (
    region as unknown as { bounds?: RegionalRouteBoundsInput | null }
  ).bounds;
  const spanLng = bounds?.spanLng ?? bounds?.longitudeSpan;
  if (
    !bounds ||
    ![
      bounds.west,
      bounds.east,
      bounds.south,
      bounds.north,
      bounds.centerLng,
      spanLng,
    ].every(Number.isFinite) ||
    bounds.south > bounds.north ||
    bounds.south < -90 ||
    bounds.north > 90 ||
    spanLng === undefined ||
    spanLng < 0 ||
    spanLng > 360
  ) {
    return undefined;
  }
  return { ...bounds, spanLng };
}

function longitudeNearestTarget(lng: number, target: number) {
  return lng + Math.round((target - lng) / 360) * 360;
}

export function regionalFitBounds(
  region: RouteRegion,
): [[number, number], [number, number]] | undefined {
  const bounds = validBounds(region);
  if (!bounds) return undefined;

  const halfSpan = bounds.spanLng / 2;
  const west = longitudeNearestTarget(
    bounds.west,
    bounds.centerLng - halfSpan,
  );
  const east = longitudeNearestTarget(
    bounds.east,
    bounds.centerLng + halfSpan,
  );

  return [
    [west, bounds.south],
    [east, bounds.north],
  ];
}

export function regionalRouteCollection(region: RouteRegion) {
  const bounds = validBounds(region);
  const routes = bounds ? region.routes.filter(validRecordedTrace) : [];

  return {
    type: "FeatureCollection" as const,
    features: routes.map((route) => ({
      type: "Feature" as const,
      properties: { slug: route.slug, name: route.name },
      geometry: {
        type: "LineString" as const,
        coordinates: unwrappedTrace(route.trace, bounds!.centerLng),
      },
    })),
  };
}

export function projectedRegionalRoutePaths(
  routes: ReturnType<typeof regionalRouteCollection>,
  project: (coordinate: [number, number]) => ProjectedPoint,
) {
  return routes.features.map((feature) =>
    feature.geometry.coordinates
      .map((coordinate, index) => {
        const point = project(coordinate as [number, number]);
        return `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
      })
      .join(" "),
  );
}

export function regionalMapPadding(width: number, height: number) {
  const trayHeight = height <= 400 ? 144 : 192;
  const insets = atlasViewportInsets(Math.max(1, width), Math.max(1, height));
  return { ...insets, bottom: Math.max(insets.bottom, trayHeight + 24) };
}

function fitRegionalRoutes(
  map: MapLibreMap,
  host: HTMLDivElement,
  bounds: [[number, number], [number, number]],
) {
  map.fitBounds(bounds, {
    padding: regionalMapPadding(host.clientWidth, host.clientHeight),
    maxZoom: 14,
    duration: 0,
  });
  const center = map.getCenter();
  host.dataset.mapCenter = `${center.lng.toFixed(5)},${center.lat.toFixed(5)}`;
  host.dataset.mapZoom = map.getZoom().toFixed(2);
}

interface AtlasRegionalFallbackProps {
  region: RouteRegion;
  selectedRoute?: RouteSummary;
  onSelectRoute?: (route: RouteSummary) => void;
  onReady?: () => void;
  /** The map settled without loading (offline, timeout, errors, no geometry). */
  onUnavailable?: () => void;
}

export const AtlasRegionalFallback = forwardRef<AtlasGlobeHandle, AtlasRegionalFallbackProps>(function AtlasRegionalFallback({
  region,
  selectedRoute,
  onSelectRoute,
  onReady,
  onUnavailable,
}, forwardedRef) {
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | undefined>(undefined);
  const onSelectRouteRef = useRef(onSelectRoute);
  const [lifecycle, dispatch] = useReducer(reduceRegionalFallback, undefined, initialRegionalFallbackState);
  const status = lifecycle.phase;
  const sessionRef = useRef(0);
  const [routePaths, setRoutePaths] = useState<string[]>([]);
  const routes = useMemo(() => regionalRouteCollection(region), [region]);
  const bounds = useMemo(() => regionalFitBounds(region), [region]);
  useImperativeHandle(forwardedRef, () => ({
    zoomIn: () => mapRef.current?.zoomIn(),
    zoomOut: () => mapRef.current?.zoomOut(),
    resetView: () => {
      if (mapRef.current && hostRef.current && bounds) {
        fitRegionalRoutes(mapRef.current, hostRef.current, bounds);
      }
    },
  }), [bounds]);
  onSelectRouteRef.current = onSelectRoute;
  // A history transition can reuse a loaded fallback while the world engine
  // resets presentation readiness. Reconcile the visible map with each new
  // presentation callback, rather than only notifying on its first load.
  useEffect(() => {
    if (status === "ready") onReady?.();
  }, [onReady, status]);
  useEffect(() => {
    if (status === "unavailable") onUnavailable?.();
  }, [onUnavailable, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getLayer("regional-route-thread")) return;
    const selectedSlug = selectedRoute?.slug ?? "";
    map.setPaintProperty("regional-route-thread", "line-color", [
      "case",
      ["==", ["get", "slug"], selectedSlug],
      ROUTE_THREAD_STYLE.marker,
      ROUTE_THREAD_STYLE.color,
    ]);
    map.setPaintProperty("regional-route-thread", "line-width", [
      "case",
      ["==", ["get", "slug"], selectedSlug],
      3.5,
      2,
    ]);
    map.setPaintProperty("regional-route-thread", "line-opacity", [
      "case",
      ["==", ["get", "slug"], selectedSlug],
      1,
      selectedSlug ? 0.52 : 0.9,
    ]);
  }, [selectedRoute?.slug]);

  useEffect(() => {
    const host = hostRef.current;
    const session = ++sessionRef.current;
    const hasGeometry = Boolean(host && bounds && routes.features.length);
    dispatch({ type: "sessionStarted", session, hasGeometry });
    // Every session starts without paths, so one without geometry cannot keep
    // the previous region's overlay.
    setRoutePaths([]);
    if (!host || !bounds || routes.features.length === 0) return;

    let active = true;
    let loadTimer: number | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let creditObserver: ResizeObserver | undefined;
    let map: MapLibreMap;

    try {
      map = new maplibregl.Map({
        container: host,
        style: STYLE_URL,
        center: [validBounds(region)!.centerLng, (bounds[0][1] + bounds[1][1]) / 2],
        zoom: 8,
        pitch: 0,
        bearing: 0,
        attributionControl: { compact: true },
      });
      mapRef.current = map;
    } catch {
      host.replaceChildren();
      dispatch({ type: "constructionFailed", session });
      return;
    }

    const markUnavailable = () => {
      if (active) dispatch({ type: "loadTimedOut", session });
    };
    // Without a connection the style cannot arrive; say so now, not at the deadline.
    const markOffline = () => {
      if (active) dispatch({ type: "connectionLost", session });
    };
    // The status notice sits above the map's credits, however tall they wrap.
    const credits = host.querySelector<HTMLElement>(".maplibregl-ctrl-bottom-right");
    const frame = frameRef.current;
    const placeNoticeAboveCredits = () => {
      if (!frame || !credits) return;
      const offset = frame.getBoundingClientRect().bottom - credits.getBoundingClientRect().top;
      frame.style.setProperty("--atlas-map-credit-offset", `${Math.max(0, Math.round(offset))}px`);
    };
    const handleError = () => {
      if (active) dispatch({ type: "mapErrored", session });
    };
    const updateRouteOverlay = () => {
      setRoutePaths(
        projectedRegionalRoutePaths(routes, (coordinate) =>
          map.project(coordinate),
        ),
      );
    };
    const handleResize = () => {
      map.resize();
      fitRegionalRoutes(map, host, bounds);
      updateRouteOverlay();
      placeNoticeAboveCredits();
      map.once("idle", () => {
        if (active) host.dataset.mapRendered = "true";
      });
      map.triggerRepaint();
    };
    const handleLoad = () => {
      if (!active) return;
      map.addSource("regional-routes", { type: "geojson", data: routes });
      map.addLayer({
        id: "regional-route-halo",
        type: "line",
        source: "regional-routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ROUTE_THREAD_STYLE.halo,
          "line-width": 4.5,
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "regional-route-thread",
        type: "line",
        source: "regional-routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "slug"], selectedRoute?.slug ?? ""],
            ROUTE_THREAD_STYLE.marker,
            ROUTE_THREAD_STYLE.color,
          ],
          "line-width": [
            "case",
            ["==", ["get", "slug"], selectedRoute?.slug ?? ""],
            3.5,
            2,
          ],
          "line-opacity": [
            "case",
            ["==", ["get", "slug"], selectedRoute?.slug ?? ""],
            1,
            selectedRoute ? 0.52 : 0.9,
          ],
        },
      });
      map.addLayer({
        id: "regional-route-hit-target",
        type: "line",
        source: "regional-routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#000000",
          "line-width": 18,
          "line-opacity": 0.01,
        },
      });
      map.on("click", "regional-route-hit-target", (event) => {
        const slug = event.features?.[0]?.properties?.slug;
        const route = region.routes.find((candidate) => candidate.slug === slug);
        if (route) onSelectRouteRef.current?.(route);
      });
      map.on("mouseenter", "regional-route-hit-target", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "regional-route-hit-target", () => {
        map.getCanvas().style.cursor = "";
      });
      map.resize();
      fitRegionalRoutes(map, host, bounds);
      updateRouteOverlay();
      map.getCanvas().setAttribute(
        "aria-label",
        `${region.name} recorded routes on a regional map`,
      );
      if (loadTimer !== undefined) window.clearTimeout(loadTimer);
      dispatch({ type: "mapLoaded", session });
    };

    map.on("error", handleError);
    map.on("moveend", updateRouteOverlay);
    map.once("load", handleLoad);
    loadTimer = window.setTimeout(markUnavailable, LOAD_TIMEOUT_MS);
    window.addEventListener("offline", markOffline);
    if (!navigator.onLine) markOffline();

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(host);
      if (credits) {
        creditObserver = new ResizeObserver(placeNoticeAboveCredits);
        creditObserver.observe(credits);
      }
    }

    return () => {
      active = false;
      if (loadTimer !== undefined) window.clearTimeout(loadTimer);
      resizeObserver?.disconnect();
      creditObserver?.disconnect();
      window.removeEventListener("offline", markOffline);
      frame?.style.removeProperty("--atlas-map-credit-offset");
      map.off("error", handleError);
      map.off("load", handleLoad);
      map.off("moveend", updateRouteOverlay);
      map.remove();
      if (mapRef.current === map) mapRef.current = undefined;
      host.replaceChildren();
    };
  }, [bounds, region, routes]);

  const statusCopy =
    status === "loading"
      ? `Loading ${region.name} map.`
      : status === "ready"
        ? "3D terrain partially unavailable."
        : lifecycle.phase === "unavailable" && lifecycle.reason === "offline"
          ? "Regional map needs a connection."
          : "Regional map unavailable.";

  return (
    <div
      ref={frameRef}
      data-atlas-engine="maplibre-regional-fallback"
      data-map-status={status}
      data-region-route-count={routes.features.length}
      className="relative h-full w-full overflow-hidden bg-atlas-ground"
    >
      <div
        ref={hostRef}
        role="img"
        aria-label={`${region.name} regional route map`}
        className="h-full w-full"
      />
      {status === "loading" ? <div className="absolute inset-0 z-[2] bg-atlas-ground" /> : null}
      <svg
        aria-hidden="true"
        data-regional-route-overlay="true"
        className="pointer-events-none absolute inset-0 z-[1] size-full"
      >
        {routePaths.map((path, index) => {
          const slug = routes.features[index]?.properties.slug;
          const active = slug === selectedRoute?.slug;
          return (
          <g key={`${region.name}-${slug ?? index}`}>
            <path
              d={path}
              data-route-hit-target={slug}
              fill="none"
              stroke="transparent"
              strokeWidth="18"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="pointer-events-auto cursor-pointer"
              onClick={() => {
                const route = region.routes.find((candidate) => candidate.slug === slug);
                if (route) onSelectRouteRef.current?.(route);
              }}
            />
            <path
              d={path}
              fill="none"
              stroke={ROUTE_THREAD_STYLE.halo}
              strokeWidth={active ? "4.5" : "3"}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={active ? "0.9" : "0.6"}
            />
            <path
              d={path}
              fill="none"
              stroke={active ? ROUTE_THREAD_STYLE.marker : ROUTE_THREAD_STYLE.color}
              strokeWidth={active ? "3.5" : "2"}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
          );
        })}
      </svg>
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none absolute bottom-[max(calc(var(--atlas-tray-height,12rem)+2.75rem),calc(var(--atlas-map-credit-offset,0px)+0.5rem))] left-4 z-10 max-w-[calc(100%-6rem)] border border-white/25 bg-surface px-3 py-2 text-xs text-white"
      >
        {statusCopy}
      </div>
    </div>
  );
});
