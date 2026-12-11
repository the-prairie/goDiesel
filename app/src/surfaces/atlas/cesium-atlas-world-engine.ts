import {
  BoundingSphere,
  buildModuleUrl,
  Cartesian3,
  Cesium3DTileset,
  ClassificationType,
  Math as CesiumMath,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  Entity,
  HeadingPitchRoll,
  HeadingPitchRange,
  ImageryLayer,
  PerspectiveFrustum,
  PolylineOutlineMaterialProperty,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  SceneTransforms,
  TileMapServiceImageryProvider,
  Viewer,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";

import {
  sampleRegionalRoutePoints,
  sampleGlobalRoutePoints,
  type AtlasRegionProjection,
  type AtlasWorldEngine,
  type AtlasWorldEngineMountOptions,
} from "@/surfaces/atlas/atlas-world";
import {
  atlasCameraFrame,
  atlasRegionTransitionDurationSeconds,
} from "@/surfaces/atlas/atlas-region-camera";
import type { RouteRegion } from "@/data/route-regions";
import type { RouteSummary } from "@/domain/route";
import { rgbaPixelsLookBlank } from "@/providers/render-health";
import {
  CESIUM_GROUND_ROUTE_OPTIONS,
  GOOGLE_3D_TILES_RENDER_OPTIONS,
} from "@/providers/cesium-render-quality";

import { atlasOrbitalPitchLimit, atlasResolutionScale } from "@/surfaces/atlas/atlas-render-quality";
import { installAtlasAttribution } from "@/surfaces/atlas/atlas-attribution";
import {
  ATLAS_GLOBAL_POSE,
  atlasCameraPoseIntent,
  atlasCameraState,
  atlasEngineDataset,
  atlasEngineHasViewer,
  atlasEngineRunIsCurrent,
  atlasGlobeIsSettled,
  atlasRegionIsCurrent,
  initialAtlasWorldEngineState,
  reduceAtlasWorldEngine,
  type AtlasGlobalCamera,
  type AtlasRegionalOutcomeEvent,
  type AtlasWorldEngineEvent,
  type AtlasWorldEngineState,
} from "@/surfaces/atlas/atlas-world-engine-state";

const DEFAULT_VIEW = { lat: 24, lng: 12, heightM: ATLAS_GLOBAL_POSE.heightM };
const ROUTE_COLOR = Color.fromCssColorString("#b8c4c0");
const SELECTED_ROUTE_COLOR = Color.fromCssColorString("#f5f5f5");
const ROUTE_CASING_COLOR = Color.fromCssColorString("#18221f");
const TERRAIN_READY_TIMEOUT_MS = 8_000;
const TERRAIN_DIAGNOSTIC_INTERVAL_MS = 4_000;
const REGIONAL_CAMERA_PITCH_RADIANS = -1.02;

export function guardAtlasCameraRotation(camera: Pick<Viewer["camera"], "rotate">) {
  const rotate = camera.rotate.bind(camera);
  camera.rotate = (axis, angle) => {
    // Cesium 1.143's centered pinch can compute identical target/center normals
    // whose dot product rounds below 1, then rotate around their zero cross
    // product. That rotation is a no-op; normalizing its axis stops rendering.
    // Leave every nonzero axis (and invalid/nonfinite input) to Cesium.
    if (axis.x === 0 && axis.y === 0 && axis.z === 0 &&
      (angle === undefined || Number.isFinite(angle))) return;
    rotate(axis, angle);
  };
}

interface RegionRouteEntity {
  regionName: string;
  route: RouteSummary;
  entity: Entity;
}

export function routeForPickedEntity(
  routeEntities: ReadonlyArray<RegionRouteEntity>,
  selectedRegionName: string | undefined,
  pickedEntity: Entity | undefined,
) {
  if (!selectedRegionName || !pickedEntity) return undefined;
  return routeEntities.find(
    ({ regionName, entity }) =>
      regionName === selectedRegionName && entity === pickedEntity,
  )?.route;
}

function canvasLooksBlank(canvas: HTMLCanvasElement) {
  const gl =
    canvas.getContext("webgl2") ??
    (canvas.getContext("webgl") as WebGLRenderingContext | null);
  if (!gl || canvas.width < 16 || canvas.height < 16) return false;
  const blockSize = 8;
  const samples = [
    [0.2, 0.2],
    [0.5, 0.2],
    [0.8, 0.2],
    [0.2, 0.65],
    [0.5, 0.65],
    [0.8, 0.65],
  ];
  const sampleSize = blockSize * blockSize * 4;
  const pixels = new Uint8Array(sampleSize * samples.length);
  try {
    samples.forEach(([xRatio, yRatio], sampleIndex) => {
      const x = Math.floor((canvas.width - blockSize) * xRatio);
      const y = Math.floor((canvas.height - blockSize) * yRatio);
      gl.readPixels(
        x,
        y,
        blockSize,
        blockSize,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels.subarray(sampleIndex * sampleSize, (sampleIndex + 1) * sampleSize),
      );
    });
  } catch {
    return false;
  }
  return rgbaPixelsLookBlank(pixels);
}

/**
 * Whether Cesium can create its context here. Cesium asks for WebGL2 whenever
 * the browser defines it and uses WebGL1 only where WebGL2 does not exist, so
 * a browser that defines WebGL2 but cannot create one (a lost GPU process, a
 * blocklisted driver, the context limit) cannot start the world.
 */
function webglAvailable() {
  try {
    const canvas = document.createElement("canvas");
    const contextType = typeof WebGL2RenderingContext === "undefined" ? "webgl" : "webgl2";
    return Boolean(canvas.getContext(contextType));
  } catch {
    return false;
  }
}

function globalFlightDurationMs() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 600;
}

/**
 * The space behind the globe. `--atlas-ground` in src/index.css owns the
 * colour; a missing or unreadable token fails the mount instead of leaving
 * Cesium's default black.
 */
export function atlasGroundColor(element: Element): Color {
  const ground = getComputedStyle(element).getPropertyValue("--atlas-ground").trim();
  const color = ground ? Color.fromCssColorString(ground) : undefined;
  if (!color) {
    throw new Error(
      `--atlas-ground ${ground ? `is not a CSS colour (${ground})` : "is not set on the Atlas container"}; define it in src/index.css.`,
    );
  }
  return color;
}

export class CesiumAtlasWorldEngine implements AtlasWorldEngine {
  private viewer?: Viewer;
  private resizeObserver?: ResizeObserver;
  private removeAttribution?: () => void;
  private regions: RouteRegion[] = [];
  private routeEntities: RegionRouteEntity[] = [];
  private removeRenderErrorListener?: () => void;
  private removeCameraChangedListener?: () => void;
  private keyDownHandler?: (event: KeyboardEvent) => void;
  private onStatus?: AtlasWorldEngineMountOptions["onStatus"];
  private onSelectRoute?: AtlasWorldEngineMountOptions["onSelectRoute"];
  private routeSelectionHandler?: ScreenSpaceEventHandler;
  private tileset?: Cesium3DTileset;
  private baseImageryLayer?: ImageryLayer;
  private removeTerrainFailureListener?: () => void;
  private cancelTerrainWait?: () => void;
  private terrainDiagnosticsTimer?: number;
  /**
   * The lifecycle owner. Every status and every lifecycle dataset attribute
   * derives from it. Measured camera telemetry (`renderScale`, `cameraHeight`,
   * and the live `cameraTarget`/`cameraHeading`/`cameraPitch`) is written where
   * it is measured; nothing reads the dataset back.
   */
  private state: AtlasWorldEngineState = initialAtlasWorldEngineState();
  /** IO handles for the current global flight, guarded by its flight id. */
  private globalCameraReady: Promise<void> = Promise.resolve();
  private finishGlobalCameraWait?: () => void;
  /** Lifecycle attributes already written to `datasetCanvas`. Never read as state. */
  private datasetCanvas?: HTMLCanvasElement;
  private writtenDataset: Record<string, string> = {};
  private surfaceNormal = new Cartesian3();
  private surfaceToCamera = new Cartesian3();

  async mount({
    container,
    regions,
    onStatus,
    onSelectRoute,
  }: AtlasWorldEngineMountOptions) {
    if (this.state.mount.phase === "disposed") return;
    this.regions = regions;
    this.onStatus = onStatus;
    this.onSelectRoute = onSelectRoute;
    const { operationId } = this.transition({
      type: "mountStarted",
      routeCount: regions.reduce((count, region) => count + region.routes.length, 0),
    });

    if (!webglAvailable()) {
      this.transition({ type: "webglUnavailable", operationId });
      return;
    }

    try {
      let viewer: Viewer;
      try {
        viewer = new Viewer(container, {
          // Failures become our own `unavailable` status, never Cesium's panel.
          showRenderLoopErrors: false,
          animation: false,
          baseLayer: false,
          baseLayerPicker: false,
          fullscreenButton: false,
          geocoder: false,
          homeButton: false,
          infoBox: false,
          navigationHelpButton: false,
          sceneModePicker: false,
          scene3DOnly: true,
          skyBox: false,
          useBrowserRecommendedResolution: true,
          selectionIndicator: false,
          timeline: false,
          requestRenderMode: false,
          contextOptions: { webgl: { preserveDrawingBuffer: true } },
        });
      } catch (error) {
        // A half-built widget leaves its DOM behind; only our message remains.
        container.replaceChildren();
        throw error;
      }
      if (!atlasEngineRunIsCurrent(this.state, operationId)) {
        viewer.destroy();
        return;
      }
      this.viewer = viewer;
      guardAtlasCameraRotation(viewer.camera);
      this.removeAttribution = installAtlasAttribution(viewer.bottomContainer);
      viewer.camera.percentageChanged = 0.001;
      viewer.scene.backgroundColor = atlasGroundColor(container);
      const updateResolution = () => {
        viewer.resolutionScale = atlasResolutionScale(
          container.clientWidth, container.clientHeight, window.devicePixelRatio,
        );
        viewer.canvas.dataset.renderScale = viewer.resolutionScale.toFixed(2);
      };
      updateResolution();
      this.resizeObserver = new ResizeObserver(updateResolution);
      this.resizeObserver.observe(container);
      viewer.scene.postProcessStages.fxaa.enabled = true;
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.atmosphereLightIntensity = 30;
      }
      viewer.scene.globe.show = true;
      viewer.scene.globe.baseColor = Color.fromCssColorString("#28443a");
      viewer.scene.globe.enableLighting = false;
      viewer.scene.screenSpaceCameraController.enableCollisionDetection = true;
      viewer.scene.screenSpaceCameraController.maximumZoomDistance = 26_000_000;
      viewer.canvas.setAttribute("aria-label", "Interactive route globe");
      viewer.canvas.setAttribute(
        "aria-keyshortcuts",
        "ArrowLeft ArrowRight ArrowUp ArrowDown + -",
      );
      viewer.canvas.classList.add(
        "focus-visible:outline-none",
        "focus-visible:ring-2",
        "focus-visible:ring-inset",
        "focus-visible:ring-[#f6f2e8]",
      );
      viewer.canvas.tabIndex = 0;
      this.transition({ type: "viewerAttached", operationId });

      const imagery = await TileMapServiceImageryProvider.fromUrl(
        buildModuleUrl("Assets/Textures/NaturalEarthII"),
      );
      if (!atlasEngineRunIsCurrent(this.state, operationId)) return;
      this.baseImageryLayer = viewer.imageryLayers.addImageryProvider(imagery);

      this.routeEntities = regions.flatMap((region) =>
        region.routes.flatMap((route) => {
          const points = sampleGlobalRoutePoints(route);
          if (points.length < 2) return [];
          const entity = viewer.entities.add({
            name: `${route.name} route thread`,
            polyline: {
              positions: points.map((point) =>
                Cartesian3.fromDegrees(point.lng, point.lat),
              ),
              width: 2,
              ...CESIUM_GROUND_ROUTE_OPTIONS,
              classificationType: ClassificationType.BOTH,
              material: new ColorMaterialProperty(ROUTE_COLOR.withAlpha(0.8)),
            },
          });
          return [{ regionName: region.name, route, entity }];
        }),
      );

      this.installKeyboardControls(viewer);
      this.installRouteSelection(viewer);
      this.removeCameraChangedListener = viewer.camera.changed.addEventListener(() => {
        const height = viewer.camera.positionCartographic.height;
        const pitchLimit = atlasOrbitalPitchLimit(height);
        if (height > 1_000_000 && viewer.camera.pitch > pitchLimit + 0.001 &&
          atlasCameraState(this.state) !== "transitioning") {
          viewer.camera.setView({ orientation: {
            heading: viewer.camera.heading, pitch: pitchLimit, roll: 0,
          } });
        }
        viewer.canvas.dataset.cameraHeight =
          viewer.camera.positionCartographic.height.toFixed(0);
        viewer.canvas.dataset.cameraTarget =
          viewer.camera.positionCartographic.height.toFixed(0);
        viewer.canvas.dataset.cameraHeading = viewer.camera.heading.toFixed(6);
        viewer.canvas.dataset.cameraPitch = viewer.camera.pitch.toFixed(6);
      });
      this.removeRenderErrorListener = viewer.scene.renderError.addEventListener(() => {
        this.transition({ type: "renderFailed", operationId });
      });
      void this.moveToGlobalView();
      await this.waitForGlobalCameraSettlement();
      this.transition({ type: "mountSettled", operationId });
    } catch (error) {
      if (!atlasEngineRunIsCurrent(this.state, operationId)) return;
      console.warn("Cesium Atlas unavailable", error);
      this.transition({ type: "mountFailed", operationId });
    }
  }

  setSelectedRegion(region?: RouteRegion) {
    if (!this.liveViewer) return;
    if (region) {
      const previous = this.state;
      const next = this.transition({
        type: "regionSelected",
        regionName: region.name,
        routeCount: region.routes.length,
      });
      if (next === previous) return;
      this.styleRouteEntities();
      void this.enterRegionalTerrain(region, next.regional.operationId);
      return;
    }
    const alreadyGlobal = atlasGlobeIsSettled(this.state);
    const previous = this.state;
    const next = this.transition({
      type: "selectionCleared",
      durationMs: globalFlightDurationMs(),
    });
    if (next === previous) return;
    this.styleRouteEntities();
    this.leaveRegionalTerrain();
    this.restoreGlobalRouteGeometry();
    if (alreadyGlobal) return;
    this.flyGlobalIfStarted(previous.camera);
    const regionalOperationId = next.regional.operationId;
    void this.globalCameraReady.then(() => {
      this.transition({ type: "globalViewRestored", regionalOperationId });
    });
  }

  setSelectedRoute(route?: RouteSummary) {
    this.transition({ type: "routeSelected", slug: route?.slug });
    this.styleRouteEntities();
  }

  projectRegions(): AtlasRegionProjection[] {
    const viewer = this.liveViewer;
    if (!viewer) return [];
    return this.regions.map((region) => {
      const position = Cartesian3.fromDegrees(region.centerLng, region.centerLat);
      const projected = SceneTransforms.worldToWindowCoordinates(
        viewer.scene,
        position,
      );
      return {
        name: region.name,
        x: projected?.x ?? 0,
        y: projected?.y ?? 0,
        visible: Boolean(
          projected &&
            Cartesian3.dot(
              Cartesian3.normalize(position, this.surfaceNormal),
              Cartesian3.normalize(
                Cartesian3.subtract(
                  viewer.camera.positionWC,
                  position,
                  this.surfaceToCamera,
                ),
                this.surfaceToCamera,
              ),
            ) > 0,
        ),
      };
    });
  }

  zoomIn() {
    this.zoomBy(0.72);
  }

  zoomOut() {
    this.zoomBy(1.35);
  }

  resetView() {
    void this.moveToGlobalView();
  }

  /** Starts a global flight, or joins the active one. */
  private moveToGlobalView(): Promise<void> {
    if (!this.liveViewer) return Promise.resolve();
    const previous = this.state.camera;
    this.transition({ type: "globalViewRequested", durationMs: globalFlightDurationMs() });
    this.flyGlobalIfStarted(previous);
    return this.globalCameraReady;
  }

  /** Performs the flight IO when the last transition allocated a new global flight. */
  private flyGlobalIfStarted(previous: AtlasGlobalCamera) {
    const viewer = this.liveViewer;
    const camera = this.state.camera;
    if (!viewer || camera.state !== "flying" || camera.flightId === previous.flightId) return;
    const { flightId, durationMs } = camera;
    this.resetFrustumOffsets();

    this.globalCameraReady = new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (this.finishGlobalCameraWait === finish) {
          this.finishGlobalCameraWait = undefined;
        }
        this.transition({ type: "globalFlightSettled", flightId });
        resolve();
      };
      this.finishGlobalCameraWait = finish;
      viewer.camera.flyTo({
        destination: Cartesian3.fromDegrees(
          DEFAULT_VIEW.lng,
          DEFAULT_VIEW.lat,
          DEFAULT_VIEW.heightM,
        ),
        orientation: new HeadingPitchRoll(0, -CesiumMath.PI_OVER_TWO, 0),
        duration: durationMs / 1_000,
        complete: finish,
        cancel: finish,
      });
      if (durationMs === 0) finish();
    });
  }

  /** Resolves once the latest global flight settled and no newer flight replaced it. */
  private async waitForGlobalCameraSettlement() {
    while (this.state.mount.phase !== "disposed") {
      const { flightId } = this.state.camera;
      const cameraReady = this.globalCameraReady;
      await cameraReady;
      if (
        flightId === this.state.camera.flightId &&
        cameraReady === this.globalCameraReady
      ) {
        return;
      }
    }
  }

  destroy() {
    this.transition({ type: "disposed" });
    this.finishGlobalCameraWait?.();
    this.finishGlobalCameraWait = undefined;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.removeAttribution?.();
    this.removeAttribution = undefined;
    this.leaveRegionalTerrain();
    this.removeRenderErrorListener?.();
    this.removeCameraChangedListener?.();
    if (this.viewer && this.keyDownHandler) {
      this.viewer.canvas.removeEventListener("keydown", this.keyDownHandler);
    }
    this.routeSelectionHandler?.destroy();
    this.viewer?.destroy();
    this.viewer = undefined;
    this.regions = [];
    this.routeEntities = [];
    this.removeRenderErrorListener = undefined;
    this.removeCameraChangedListener = undefined;
    this.keyDownHandler = undefined;
    this.routeSelectionHandler = undefined;
    this.onStatus = undefined;
    this.onSelectRoute = undefined;
    this.datasetCanvas = undefined;
    this.writtenDataset = {};
  }

  private async enterRegionalTerrain(
    region: RouteRegion,
    operationId: number,
  ) {
    const viewer = this.liveViewer;
    if (!viewer) return;
    // The region transition already superseded any global flight; release its waiter.
    this.finishGlobalCameraWait?.();
    this.finishGlobalCameraWait = undefined;
    this.leaveRegionalTerrain();
    viewer.useDefaultRenderLoop = true;
    viewer.scene.globe.show = true;
    try {
      this.showRegionalRouteGeometry(region);
      const routePositions = region.routes.flatMap((route) =>
        sampleRegionalRoutePoints(route).map((point) =>
          Cartesian3.fromDegrees(
            point.lng,
            point.lat,
            Number.isFinite(point.elev) ? Math.max(0, point.elev) : 0,
          ),
        ),
      );
      if (routePositions.length < 2) {
        this.transitionRegion({ type: "terrainFailed", operationId });
        return;
      }

      const sphere = BoundingSphere.fromPoints(routePositions);
      const frustum = viewer.camera.frustum;
      const verticalFov =
        frustum instanceof PerspectiveFrustum
          ? (frustum.fovy ?? CesiumMath.toRadians(60))
          : CesiumMath.toRadians(60);
      const viewport = {
        width: Math.max(1, viewer.canvas.clientWidth),
        height: Math.max(1, viewer.canvas.clientHeight),
      };
      const frame = atlasCameraFrame(sphere.radius, viewport, verticalFov);
      // Cesium's globe/atmosphere passes do not share a stable off-axis
      // projection at planetary distances. Keep a symmetric frustum; reserve
      // room for controls through the fit range instead of shifting projection.
      this.resetFrustumOffsets();
      const reducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const duration = atlasRegionTransitionDurationSeconds(reducedMotion);
      this.transition({
        type: "regionFramed",
        regionalOperationId: operationId,
        framing: {
          rangeM: frame.rangeM,
          sphereRadiusM: sphere.radius,
          pitchRadians: REGIONAL_CAMERA_PITCH_RADIANS,
        },
        durationMs: Math.round(duration * 1_000),
      });

      const cameraReady = new Promise<void>((resolve) => {
        viewer.camera.flyToBoundingSphere(sphere, {
          duration,
          offset: new HeadingPitchRange(
            0,
            REGIONAL_CAMERA_PITCH_RADIANS,
            frame.rangeM,
          ),
          complete: resolve,
          cancel: resolve,
        });
      });

      const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
      if (!apiKey) {
        await cameraReady;
        this.transitionRegion({ type: "terrainFailed", operationId });
        return;
      }

      const tilesetUrl = `https://tile.googleapis.com/v1/3dtiles/root.json?key=${encodeURIComponent(apiKey)}`;
      const tileset = await Cesium3DTileset.fromUrl(tilesetUrl, {
        showCreditsOnScreen: true,
        ...GOOGLE_3D_TILES_RENDER_OPTIONS,
        enableCollision: true,
      });
      if (!this.regionIsCurrent(operationId)) {
        tileset.destroy();
        return;
      }
      this.tileset = tileset;
      viewer.scene.primitives.add(tileset);
      viewer.bottomContainer.setAttribute("data-google", "true");
      this.removeTerrainFailureListener = tileset.tileFailed.addEventListener(() => {
        this.transitionRegion({ type: "tileFailed", operationId, atMs: performance.now() });
      });
      const [, terrainReady] = await Promise.all([
        cameraReady,
        this.waitForUsefulTerrain(tileset),
      ]);
      if (!this.regionIsCurrent(operationId)) return;
      this.transitionRegion({ type: "transitionSettled", operationId, terrainReady });
    } catch (error) {
      if (!this.regionIsCurrent(operationId)) return;
      console.warn("Regional terrain unavailable", error);
      this.transitionRegion({ type: "terrainFailed", operationId });
    }
  }

  private showRegionalRouteGeometry(region: RouteRegion) {
    this.routeEntities.forEach(({ regionName, route, entity }) => {
      entity.show = regionName === region.name;
      if (!entity.polyline || regionName !== region.name) return;
      entity.polyline.positions = new ConstantProperty(
        sampleRegionalRoutePoints(route).map((point) =>
          Cartesian3.fromDegrees(point.lng, point.lat),
        ),
      );
    });
    this.styleRouteEntities();
  }

  private restoreGlobalRouteGeometry() {
    this.routeEntities.forEach(({ route, entity }) => {
      entity.show = true;
      if (!entity.polyline) return;
      entity.polyline.positions = new ConstantProperty(
        sampleGlobalRoutePoints(route).map((point) =>
          Cartesian3.fromDegrees(point.lng, point.lat),
        ),
      );
    });
    this.styleRouteEntities();
  }

  private styleRouteEntities() {
    this.routeEntities.forEach(({ regionName, route, entity }) => {
      if (!entity.polyline) return;
      const inSelectedRegion = regionName === this.selectedRegionName;
      const active =
        inSelectedRegion && route.slug === this.selectedRouteSlug;
      entity.polyline.width = new ConstantProperty(active ? 3.5 : 2);
      entity.polyline.zIndex = new ConstantProperty(active ? 11 : 10);
      entity.polyline.material = active
        ? new PolylineOutlineMaterialProperty({
            color: SELECTED_ROUTE_COLOR,
            outlineColor: ROUTE_CASING_COLOR.withAlpha(0.7),
            outlineWidth: 0.65,
          })
        : new ColorMaterialProperty(
            ROUTE_COLOR.withAlpha(
              this.selectedRegionName ? (inSelectedRegion ? 0.65 : 0.2) : 0.8,
            ),
          );
    });
  }

  private waitForUsefulTerrain(tileset: Cesium3DTileset) {
    if (tileset.tilesLoaded) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let removeLoaded: (() => void) | undefined;
      let cancelWait: (() => void) | undefined;
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        removeLoaded?.();
        if (timeout !== undefined) globalThis.clearTimeout(timeout);
        if (this.cancelTerrainWait === cancelWait) this.cancelTerrainWait = undefined;
        resolve(ready);
      };
      removeLoaded = tileset.allTilesLoaded.addEventListener(() => finish(true));
      timeout = globalThis.setTimeout(
        () => finish(false),
        TERRAIN_READY_TIMEOUT_MS,
      );
      cancelWait = () => finish(false);
      this.cancelTerrainWait = cancelWait;
    });
  }

  private get selectedRegionName() {
    const regional = this.state.regional;
    return "regionName" in regional ? regional.regionName : undefined;
  }

  private get selectedRouteSlug() {
    return this.state.routeSlug;
  }

  /** The viewer, while the reducer says this run owns one. */
  private get liveViewer() {
    return atlasEngineHasViewer(this.state) ? this.viewer : undefined;
  }

  private startTerrainDiagnostics(operationId: number) {
    this.terrainDiagnosticsTimer = window.setInterval(() => {
      if (!this.regionIsCurrent(operationId)) return;
      const canvas = this.viewer?.canvas;
      if (!canvas) return;
      this.transitionRegion({ type: "frameObserved", operationId, blank: canvasLooksBlank(canvas) });
    }, TERRAIN_DIAGNOSTIC_INTERVAL_MS);
  }

  private transitionRegion(event: AtlasRegionalOutcomeEvent) {
    const previous = this.state.regional;
    const next = this.transition({ type: "regionalOutcome", event }).regional;
    const viewer = this.liveViewer;
    if (!viewer || previous.status === next.status) return;
    if (next.status === "ready") {
      // Photorealistic tiles supply the surface; an ellipsoid can intersect it.
      viewer.scene.globe.show = false;
      if (this.baseImageryLayer) this.baseImageryLayer.show = false;
      this.startTerrainDiagnostics(next.operationId);
    } else if (next.status === "fallback") {
      this.clearRegionalTiles();
      viewer.useDefaultRenderLoop = false;
    }
  }

  private regionIsCurrent(operationId: number) {
    return atlasRegionIsCurrent(this.state, operationId);
  }

  /**
   * The only state change in the engine. Writes the lifecycle dataset derived
   * from the new state, then publishes the status the transition announced.
   */
  private transition(event: AtlasWorldEngineEvent) {
    const previous = this.state;
    const next = reduceAtlasWorldEngine(previous, event);
    this.state = next;
    if (next !== previous) this.writeDataset(previous, next);
    if (next.statusRevision !== previous.statusRevision && next.status) {
      this.onStatus?.(next.status);
    }
    return next;
  }

  private writeDataset(previous: AtlasWorldEngineState, next: AtlasWorldEngineState) {
    const viewer = atlasEngineHasViewer(next) ? this.viewer : undefined;
    if (!viewer) return;
    const dataset = viewer.canvas.dataset;
    if (this.datasetCanvas !== viewer.canvas) {
      this.datasetCanvas = viewer.canvas;
      this.writtenDataset = {};
    }
    for (const [key, value] of Object.entries(atlasEngineDataset(next))) {
      if (this.writtenDataset[key] === value) continue;
      this.writtenDataset[key] = value;
      dataset[key] = value;
    }
    Object.assign(dataset, atlasCameraPoseIntent(previous, next));
  }

  private leaveRegionalTerrain() {
    this.clearRegionalTiles();
    // Resource release: runs on the viewer handle, including during destroy().
    const viewer = this.viewer;
    if (!viewer) return;
    viewer.bottomContainer.setAttribute("data-google", "false");
    viewer.bottomContainer.setAttribute("data-sources-open", "false");
    viewer.useDefaultRenderLoop = true;
    viewer.scene.globe.show = true;
    if (this.baseImageryLayer) this.baseImageryLayer.show = true;
    this.resetFrustumOffsets();
  }

  private clearRegionalTiles() {
    this.removeTerrainFailureListener?.();
    this.removeTerrainFailureListener = undefined;
    this.cancelTerrainWait?.();
    this.cancelTerrainWait = undefined;
    if (this.terrainDiagnosticsTimer !== undefined) {
      window.clearInterval(this.terrainDiagnosticsTimer);
    }
    this.terrainDiagnosticsTimer = undefined;
    const viewer = this.viewer;
    if (viewer && this.tileset) {
      viewer.scene.primitives.remove(this.tileset);
    }
    this.tileset = undefined;
  }

  private resetFrustumOffsets() {
    const frustum = this.viewer?.camera.frustum;
    if (!(frustum instanceof PerspectiveFrustum)) return;
    frustum.xOffset = 0;
    frustum.yOffset = 0;
  }

  private zoomBy(factor: number) {
    const viewer = this.liveViewer;
    if (!viewer) return;
    viewer.camera.cancelFlight();
    const height = viewer.camera.positionCartographic.height;
    const controller = viewer.scene.screenSpaceCameraController;
    const targetHeight = Math.max(controller.minimumZoomDistance,
      Math.min(controller.maximumZoomDistance, height * factor));
    if (targetHeight < height) viewer.camera.zoomIn(height - targetHeight);
    else viewer.camera.zoomOut(targetHeight - height);
    viewer.canvas.dataset.cameraTarget = viewer.camera.positionCartographic.height.toFixed(0);
  }

  private installKeyboardControls(viewer: Viewer) {
    this.keyDownHandler = (event) => {
      const step = CesiumMath.toRadians(6);
      if (event.key === "ArrowLeft") viewer.camera.rotateLeft(step);
      else if (event.key === "ArrowRight") viewer.camera.rotateRight(step);
      else if (event.key === "ArrowUp") viewer.camera.rotateUp(step);
      else if (event.key === "ArrowDown") viewer.camera.rotateDown(step);
      else if (event.key === "+" || event.key === "=") this.zoomIn();
      else if (event.key === "-" || event.key === "_") this.zoomOut();
      else return;
      event.preventDefault();
    };
    viewer.canvas.addEventListener("keydown", this.keyDownHandler);
  }

  private installRouteSelection(viewer: Viewer) {
    this.routeSelectionHandler?.destroy();
    this.routeSelectionHandler = new ScreenSpaceEventHandler(viewer.scene.canvas);
    this.routeSelectionHandler.setInputAction(
      (event: ScreenSpaceEventHandler.PositionedEvent) => {
        if (!this.selectedRegionName) return;
        const picked = viewer.scene.pick(event.position) as { id?: Entity } | undefined;
        const selectedRoute = routeForPickedEntity(
          this.routeEntities,
          this.selectedRegionName,
          picked?.id,
        );
        if (!selectedRoute) return;
        this.setSelectedRoute(selectedRoute);
        this.onSelectRoute?.(selectedRoute);
      },
      ScreenSpaceEventType.LEFT_CLICK,
    );
  }
}

export function createAtlasWorldEngine() {
  return (
    window.__GODIESEL_ATLAS_WORLD_FACTORY__?.() ??
    new CesiumAtlasWorldEngine()
  );
}
