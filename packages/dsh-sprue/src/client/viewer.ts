/**
 * SprueViewer — imperative Three.js stage for the Sprue pane.
 *
 * Dark viewport, mm floor grid, orbit/pan/zoom, GLB/STL loading, click
 * picking (Raycaster). React drives it through a small surface API; all
 * `three` imports are inlined into lib/client.js by esbuild (build law —
 * never external).
 *
 * Stage convention: the model is loaded as-is (glTF y-up, mm). The grid
 * sits at the model's min-Y so solids rest on it. Pick references are
 * converted to sand3d (z-up) by the caller via core/reference.ts.
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { collectCoplanarFaceTriangles } from '../core/reference.ts'
import {
  MM_PER_M,
  normalizeGltfDirectionalIntensity,
  normalizeGltfPointIntensityForMmStage,
  stageFrameMetrics,
  stageGridMetrics,
  stageShadowFrustum,
} from '../core/stage.ts'

export type ViewerLightingMode = 'auto' | 'studio' | 'scene'

export interface ViewerPick {
  partName: string | null
  /** Hit point in STAGE millimetres (GLB normalised on load — see core/stage.ts). */
  pointGltf: [number, number, number]
  normalGltf: [number, number, number]
}

const STAGE_BG = 0x14171c
const GRID_MINOR = 0x262c38
const GRID_MAJOR = 0x3a4150
const STL_COLOR = 0x9aa7b8
const HIGHLIGHT_EMISSIVE = 0x2f6fb3
const HOVER_EMISSIVE = 0x16385c
const HOVER_FACE_COLOR = 0x38bdf8

export class SprueViewer {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private raycaster = new THREE.Raycaster()
  private modelRoot: THREE.Group
  private grid: THREE.GridHelper | null = null
  private shadowFloor: THREE.Mesh | null = null
  private envTarget: THREE.WebGLRenderTarget | null = null
  private studioHemi: THREE.HemisphereLight
  private studioKey: THREE.DirectionalLight
  private studioRim: THREE.DirectionalLight
  private studioAmbient: THREE.AmbientLight
  private sceneLights: THREE.Light[] = []
  private lightingMode: ViewerLightingMode = 'auto'
  private shadowsEnabled = true
  private exposureEv = 0
  private lastBbox: THREE.Box3 | null = null
  private totalTris = 0
  private baseDpr = 1
  private interactiveDprActive = false
  private rafId = 0
  // Render-on-demand (M6.3): the rAF chain runs only while the user is
  // interacting or the damping tail is still settling; otherwise the viewer
  // sleeps and the next paint comes from requestRender().
  private loopActive = false
  private interacting = false
  private idleFrames = 0
  private renderRafId = 0
  // Camera preservation (M6.3): auto-frame only on the first model load or a
  // glb↔stl switch — revision rebuilds keep the user's inspection angle.
  private hasFramed = false
  private modelKind: 'glb' | 'stl' | null = null
  private resizeObserver: ResizeObserver | null = null
  private disposed = false
  private onClick: (ev: MouseEvent) => void
  private onDblClick: (ev: MouseEvent) => void
  private onPointerDown: (ev: PointerEvent) => void
  private onPointerMove: (ev: PointerEvent) => void
  private onPointerLeave: () => void
  private onKeyDown: (ev: KeyboardEvent) => void
  private onKeyUp: (ev: KeyboardEvent) => void
  private onWindowBlur: () => void
  private onVisibilityChange: () => void
  private pressedKeys = new Set<string>()
  private lastLoopTime = 0
  private downPos: { x: number; y: number } | null = null
  private onPick: ((pick: ViewerPick | null) => void) | null
  // Normalized wheel dolly (Slice B): OrbitControls' own wheel path scales by
  // 0.95^(|deltaY·0.01|), which is deltaMode-fragile (LINE mode ≈ 3/notch →
  // ~0.1% per event = "dead zoom" on large scenes) and subtle (5%/notch).
  // We drive the dolly ourselves with a device-normalized step instead.
  private onWheel: (ev: WheelEvent) => void
  // M8a hover state: O(1) lazy material clone on only the active hovered/selected
  // mesh so shared GLTF materials stay shared across 1,000+ part scenes.
  private selectedMesh: THREE.Mesh | null = null
  private hoveredMesh: THREE.Mesh | null = null
  private activeEmissiveMeshes = new Set<THREE.Mesh>()
  private origMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>()
  private clonedEmissiveMats = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>()
  private baseEmissive = new WeakMap<THREE.Material, number>()
  private hoverOverlay: THREE.Mesh | null = null
  private hoverOverlayMat: THREE.MeshBasicMaterial
  private hoverTriKey = ''
  private hoverRafId = 0
  private pendingHoverEv: PointerEvent | null = null
  // OrbitControls lifecycle hooks (bound so dispose() can remove them).
  private onControlsStart = (): void => {
    this.interacting = true
    this.clearHover()
    this.ensureLoop()
  }
  private onControlsEnd = (): void => {
    this.interacting = false
  }
  private onControlsChange = (): void => {
    this.ensureLoop()
  }

  constructor(container: HTMLElement, onPick?: (pick: ViewerPick | null) => void) {
    this.container = container
    this.onPick = onPick ?? null

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
    this.baseDpr = Math.min(globalThis.devicePixelRatio ?? 1, 2)
    this.renderer.setPixelRatio(this.baseDpr)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.renderer.domElement.style.outline = 'none'
    this.renderer.domElement.tabIndex = 0
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(STAGE_BG)

    // Neutral studio IBL (RoomEnvironment via PMREM): gives metallic presets
    // crisp reflections and fixes pitch-black KHR_materials_transmission (water/glass).
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer)
      this.envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04)
      this.scene.environment = this.envTarget.texture
      this.scene.environmentIntensity = 0.5
      pmrem.dispose()
    } catch {
      /* fallback safely if PMREM is unavailable */
    }

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 20_000)
    this.camera.position.set(120, 90, 120)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    // Snappy studio orbit + screen-space panning
    this.controls.dampingFactor = 0.16
    this.controls.rotateSpeed = 1.15
    this.controls.panSpeed = 1.15
    this.controls.screenSpacePanning = true
    // Wheel dolly is driven by handleWheel below (deltaMode-normalized); the
    // controls' own zoom path is disabled to avoid double-applying.
    this.controls.enableZoom = false
    this.controls.addEventListener('start', this.onControlsStart)
    this.controls.addEventListener('end', this.onControlsEnd)
    this.controls.addEventListener('change', this.onControlsChange)

    this.onWheel = (ev: WheelEvent) => this.handleWheel(ev)
    this.renderer.domElement.addEventListener('wheel', this.onWheel, { passive: false })

    // Studio 3-point rig (hemi sky/ground + shadow-casting key + cool rim + soft ambient).
    // Automatically yields to authored GLB KHR_lights_punctual in 'auto' mode so lights
    // never double-stack or clip surfaces to white.
    this.studioHemi = new THREE.HemisphereLight(0xdbe8ff, 0x3a3228, 0.65)
    this.studioKey = new THREE.DirectionalLight(0xfff8ee, 1.65)
    this.studioKey.position.set(1, 2, 1.2)
    this.studioKey.castShadow = true
    this.studioKey.shadow.mapSize.set(2048, 2048)
    this.studioRim = new THREE.DirectionalLight(0xa8c8ff, 0.45)
    this.studioRim.position.set(-1.4, 0.9, -1.2)
    this.studioAmbient = new THREE.AmbientLight(0xffffff, 0.14)
    this.scene.add(this.studioHemi, this.studioKey, this.studioKey.target, this.studioRim, this.studioAmbient)

    this.modelRoot = new THREE.Group()
    this.scene.add(this.modelRoot)

    this.hoverOverlayMat = new THREE.MeshBasicMaterial({
      color: HOVER_FACE_COLOR,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    })

    this.onClick = (ev: MouseEvent) => this.handlePick(ev)
    this.renderer.domElement.addEventListener('click', this.onClick)
    this.onDblClick = (ev: MouseEvent) => this.handleFocusPick(ev)
    this.renderer.domElement.addEventListener('dblclick', this.onDblClick)
    // Orbit drags also fire `click` — remember the pointer-down position and
    // ignore picks that moved more than a few pixels (they were orbit/pan).
    this.onPointerDown = (ev: PointerEvent) => {
      this.downPos = { x: ev.clientX, y: ev.clientY }
      this.renderer.domElement.focus({ preventScroll: true })
    }
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    this.onPointerMove = (ev: PointerEvent) => this.scheduleHover(ev)
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove)
    this.onPointerLeave = () => this.clearHover()
    this.renderer.domElement.addEventListener('pointerleave', this.onPointerLeave)

    this.onKeyDown = (ev: KeyboardEvent) => this.handleKeyDown(ev)
    this.onKeyUp = (ev: KeyboardEvent) => this.handleKeyUp(ev)
    this.onWindowBlur = () => this.pressedKeys.clear()
    this.onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        cancelAnimationFrame(this.rafId)
        this.loopActive = false
        this.pressedKeys.clear()
      } else {
        this.ensureLoop()
      }
    }
    globalThis.addEventListener?.('keydown', this.onKeyDown)
    globalThis.addEventListener?.('keyup', this.onKeyUp)
    globalThis.addEventListener?.('blur', this.onWindowBlur)
    globalThis.document?.addEventListener?.('visibilitychange', this.onVisibilityChange)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
  }

  /** Start the rAF chain if it is not already running (idempotent). */
  private ensureLoop(): void {
    if (this.disposed || this.loopActive) return
    if (typeof document !== 'undefined' && document.hidden) return
    this.loopActive = true
    this.idleFrames = 0
    this.lastLoopTime = performance.now()
    this.rafId = requestAnimationFrame(this.loop)
  }

  /**
   * Render-on-demand loop (M6.3 + WASD fly): runs only while the user is
   * interacting (mouse orbit/pan or WASD/QE keys held) or the damping tail is
   * still settling; otherwise sleeps at zero idle CPU.
   */
  private loop = (): void => {
    if (this.disposed) {
      this.loopActive = false
      return
    }
    const now = performance.now()
    const dt = Math.min((now - (this.lastLoopTime || now)) / 1000, 0.1)
    this.lastLoopTime = now
    const keyMoved = this.applyKeyboardMove(dt)
    const moved = this.controls.update() || keyMoved
    // Dynamic interaction DPR: keep 1M-3.5M tri scenes fluid while orbiting/flying,
    // then snap back to crisp baseDpr on the settled frame.
    const wantFastDpr = (this.interacting || this.pressedKeys.size > 0) && this.totalTris > 250_000
    if (wantFastDpr && !this.interactiveDprActive) {
      this.interactiveDprActive = true
      this.renderer.setPixelRatio(this.totalTris > 1_000_000 ? 0.75 : 1.0)
    } else if (!wantFastDpr && this.interactiveDprActive && !moved) {
      this.interactiveDprActive = false
      this.renderer.setPixelRatio(this.baseDpr)
    }
    this.renderer.render(this.scene, this.camera)
    if (moved) {
      this.idleFrames = 0
      this.rafId = requestAnimationFrame(this.loop)
      return
    }
    this.idleFrames += 1
    if (!this.interacting && this.pressedKeys.size === 0 && this.idleFrames > 4) {
      if (this.interactiveDprActive) {
        this.interactiveDprActive = false
        this.renderer.setPixelRatio(this.baseDpr)
        this.renderer.render(this.scene, this.camera)
      }
      this.loopActive = false
      return
    }
    this.rafId = requestAnimationFrame(this.loop)
  }

  private static isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    if (!el || typeof el.tagName !== 'string') return false
    const tag = el.tagName.toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    return el.isContentEditable === true
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    if (this.disposed || ev.ctrlKey || ev.metaKey || ev.altKey) return
    if (SprueViewer.isEditableTarget(ev.target)) return
    const k = ev.key.toLowerCase()
    if (k === 'r') {
      ev.preventDefault()
      this.resetView()
      return
    }
    if (k === 'f') {
      ev.preventDefault()
      this.frameSelection()
      return
    }
    if (
      k === 'w' || k === 'a' || k === 's' || k === 'd' ||
      k === 'q' || k === 'e' || k === 'c' || k === 'shift' ||
      k === ' ' || k === 'arrowup' || k === 'arrowdown' ||
      k === 'arrowleft' || k === 'arrowright'
    ) {
      // Only hijack Space/Arrows when the viewport canvas itself has focus
      if ((k === ' ' || k.startsWith('arrow')) && document.activeElement !== this.renderer.domElement) return
      ev.preventDefault()
      this.pressedKeys.add(k)
      this.clearHover()
      this.ensureLoop()
    }
  }

  private handleKeyUp(ev: KeyboardEvent): void {
    this.pressedKeys.delete(ev.key.toLowerCase())
  }

  /** Camera-relative WASD/QE movement scaled to current orbit distance. */
  private applyKeyboardMove(dt: number): boolean {
    if (this.pressedKeys.size === 0 || dt <= 0) return false
    const forward = new THREE.Vector3()
    this.camera.getWorldDirection(forward)
    const right = new THREE.Vector3().crossVectors(forward, this.camera.up).normalize()
    const up = new THREE.Vector3(0, 1, 0)
    const delta = new THREE.Vector3()

    if (this.pressedKeys.has('w') || this.pressedKeys.has('arrowup')) delta.add(forward)
    if (this.pressedKeys.has('s') || this.pressedKeys.has('arrowdown')) delta.sub(forward)
    if (this.pressedKeys.has('d') || this.pressedKeys.has('arrowright')) delta.add(right)
    if (this.pressedKeys.has('a') || this.pressedKeys.has('arrowleft')) delta.sub(right)
    if (this.pressedKeys.has('e') || this.pressedKeys.has(' ')) delta.add(up)
    if (this.pressedKeys.has('q') || this.pressedKeys.has('c')) delta.sub(up)

    if (delta.lengthSq() === 0) return false
    delta.normalize()
    const dist = this.camera.position.distanceTo(this.controls.target)
    const boost = this.pressedKeys.has('shift') ? 3.0 : 1.0
    const step = Math.max(dist * 0.9, 20) * boost * dt
    delta.multiplyScalar(step)
    this.camera.position.add(delta)
    this.controls.target.add(delta)
    return true
  }

  /** Frame the currently selected mesh (F key), or full model if none selected. */
  frameSelection(): void {
    if (this.disposed) return
    const targetObj: THREE.Object3D = this.selectedMesh ?? this.modelRoot
    const bbox = new THREE.Box3().setFromObject(targetObj)
    if (bbox.isEmpty()) return
    this.frameCamera(bbox)
    this.hasFramed = true
    this.requestRender()
  }

  /** Double-click any surface to re-center OrbitControls target on that point. */
  private handleFocusPick(ev: MouseEvent): void {
    if (this.disposed || this.modelRoot.children.length === 0) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const ndc = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(ndc, this.camera)
    const hits = this.raycaster.intersectObject(this.modelRoot, true)
    const hit = hits.find((h) => (h.object as THREE.Mesh).isMesh)
    if (!hit) return
    const shift = hit.point.clone().sub(this.controls.target)
    this.controls.target.copy(hit.point)
    this.camera.position.add(shift.multiplyScalar(0.5))
    this.controls.update()
    this.ensureLoop()
  }

  /** Batch a single paint for changes that do not move the camera. */
  private requestRender(): void {
    if (this.disposed || this.renderRafId !== 0) return
    this.renderRafId = requestAnimationFrame(() => {
      this.renderRafId = 0
      if (this.disposed) return
      this.renderer.render(this.scene, this.camera)
    })
  }

  private resize(): void {
    if (this.disposed) return
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.requestRender()
  }

  // ---------------------------------------------------------------- loading

  /**
   * Replace the stage with a GLB. glTF files are metric by spec (sand3d
   * writes `asset.glb` in metres); the stage is millimetres everywhere else
   * (STL uploads are raw mm, state reports mm, Slice-B clamps are mm). H2:
   * normalise the parsed scene ×1000 on load so framing, grid, clamps and
   * pick points all agree on one unit. glTF y-up, as authored by sand3d.
   */
  async loadGlb(bytes: ArrayBuffer): Promise<void> {
    const gltf = await new Promise<THREE.Group>((resolve, reject) => {
      new GLTFLoader().parse(bytes, '', (g) => resolve(g.scene as THREE.Group), (err) =>
        reject(err instanceof Error ? err : new Error(String(err))),
      )
    })
    gltf.scale.setScalar(MM_PER_M)
    this.setModel(gltf, 'glb')
  }

  /** Replace the stage with a raw STL mesh (imported uploads). STL is raw mm
   *  (project convention, same unit the GLB is normalised to in loadGlb). */
  loadStl(bytes: ArrayBuffer): void {
    const geometry = new STLLoader().parse(bytes)
    geometry.computeVertexNormals()
    const material = new THREE.MeshStandardMaterial({
      color: STL_COLOR,
      metalness: 0.1,
      roughness: 0.8,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'imported'
    const group = new THREE.Group()
    group.add(mesh)
    this.setModel(group, 'stl')
  }

  private setModel(root: THREE.Object3D, kind: 'glb' | 'stl'): void {
    this.clearModel()
    this.sceneLights = []
    this.totalTris = 0
    // Keep shared GLTF materials intact (never clone per-mesh on load — cloning
    // turns 4 shared materials into 889+ shader state switches on large scenes).
    // Snapshot authored emissives once; hover/selection lazily clones only the
    // single active mesh on demand.
    root.traverse((obj) => {
      const l = obj as THREE.Light
      if (l.isLight) {
        if (l.userData.__rawIntensity === undefined) {
          l.userData.__rawIntensity = l.intensity
        }
        const raw = Number(l.userData.__rawIntensity) || 0
        if ((l as THREE.DirectionalLight).isDirectionalLight) {
          l.intensity = normalizeGltfDirectionalIntensity(raw)
        } else if ((l as THREE.PointLight).isPointLight || (l as THREE.SpotLight).isSpotLight) {
          ;(l as THREE.PointLight).decay = 2
          l.intensity = normalizeGltfPointIntensityForMmStage(raw)
        }
        this.sceneLights.push(l)
        return
      }
      const m = obj as THREE.Mesh
      if (!m.isMesh || !m.material) return
      const idx = m.geometry?.getIndex()
      const pos = m.geometry?.getAttribute('position')
      if (idx) this.totalTris += Math.floor(idx.count / 3)
      else if (pos) this.totalTris += Math.floor(pos.count / 3)
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial
        if (std.emissive && !this.baseEmissive.has(mat)) {
          this.baseEmissive.set(mat, std.emissive.getHex())
        }
      }
      const firstMat = mats[0]
      const phys = firstMat as THREE.MeshPhysicalMaterial | undefined
      const isTransparent = Boolean(firstMat?.transparent || (phys && phys.transmission > 0.15))
      m.castShadow = !isTransparent
      m.receiveShadow = true
    })
    this.modelRoot.add(root)
    const bbox = new THREE.Box3().setFromObject(this.modelRoot)
    if (bbox.isEmpty()) return
    this.lastBbox = bbox.clone()
    this.buildGrid(bbox)
    this.buildShadowFloor(bbox)
    this.applyLighting()
    // Camera preservation (M6.3): auto-frame only the first model load or a
    // glb↔stl switch; revision rebuilds (rev 1 → rev 2) keep the user's
    // zoomed-in inspection angle. 'Reset View' re-frames explicitly.
    if (!this.hasFramed || this.modelKind !== kind) {
      this.frameCamera(bbox)
      this.hasFramed = true
    }
    this.modelKind = kind
    this.requestRender()
  }

  private removeShadowFloor(): void {
    if (!this.shadowFloor) return
    this.scene.remove(this.shadowFloor)
    this.shadowFloor.geometry.dispose()
    ;(this.shadowFloor.material as THREE.Material).dispose()
    this.shadowFloor = null
  }

  /** Subtle ground shadow receiver sitting at bbox.min.y for grounded contact shadows. */
  private buildShadowFloor(bbox: THREE.Box3): void {
    this.removeShadowFloor()
    const size3 = new THREE.Vector3()
    const center = new THREE.Vector3()
    bbox.getSize(size3)
    bbox.getCenter(center)
    const g = stageGridMetrics([size3.x, size3.y, size3.z])
    const geo = new THREE.PlaneGeometry(g.size, g.size)
    geo.rotateX(-Math.PI / 2)
    const mat = new THREE.ShadowMaterial({ opacity: 0.28, depthWrite: false })
    const floor = new THREE.Mesh(geo, mat)
    floor.position.set(center.x, bbox.min.y + 0.05, center.z)
    floor.receiveShadow = true
    floor.raycast = () => undefined // never intercept surface picks or hover
    this.scene.add(floor)
    this.shadowFloor = floor
  }

  /** Configure studio vs authored GLB lights, IBL fill, and bbox-fitted shadow frustums. */
  private applyLighting(): void {
    const hasSceneLights = this.sceneLights.length > 0
    const hasSceneDir = this.sceneLights.some((l) => (l as THREE.DirectionalLight).isDirectionalLight)
    const useSceneLights = hasSceneLights && this.lightingMode !== 'studio'
    const useStudioRig = !useSceneLights || this.lightingMode === 'studio'

    for (const l of this.sceneLights) {
      l.visible = useSceneLights
      l.castShadow = false
    }

    if (useStudioRig) {
      this.studioKey.visible = true
      this.studioKey.intensity = 1.65
      this.studioKey.castShadow = this.shadowsEnabled
      this.studioHemi.visible = true
      this.studioHemi.intensity = 0.65
      this.studioRim.visible = true
      this.studioRim.intensity = 0.45
      this.studioAmbient.visible = true
      this.studioAmbient.intensity = 0.14
      this.scene.environmentIntensity = 0.55
    } else if (this.lightingMode === 'scene') {
      this.studioKey.visible = false
      this.studioKey.castShadow = false
      this.studioHemi.visible = true
      this.studioHemi.intensity = 0.18
      this.studioRim.visible = false
      this.studioAmbient.visible = false
      this.scene.environmentIntensity = 0.3
    } else {
      // 'auto' with authored GLB lights: honor scene lights, add only gentle fill
      // (and a soft shadow-casting fill key only if the scene has point lights but no sun).
      this.studioKey.visible = !hasSceneDir
      this.studioKey.intensity = hasSceneDir ? 0 : 0.75
      this.studioKey.castShadow = !hasSceneDir && this.shadowsEnabled
      this.studioHemi.visible = true
      this.studioHemi.intensity = 0.32
      this.studioRim.visible = true
      this.studioRim.intensity = 0.22
      this.studioAmbient.visible = true
      this.studioAmbient.intensity = 0.08
      this.scene.environmentIntensity = 0.42
    }

    this.renderer.shadowMap.enabled = this.shadowsEnabled
    this.renderer.toneMappingExposure = Math.pow(2, this.exposureEv)
    if (this.shadowFloor) this.shadowFloor.visible = this.shadowsEnabled

    if (this.lastBbox) {
      const size3 = new THREE.Vector3()
      const center = new THREE.Vector3()
      this.lastBbox.getSize(size3)
      this.lastBbox.getCenter(center)
      const diag = Math.max(size3.length(), 10)
      const sf = stageShadowFrustum([size3.x, size3.y, size3.z])

      // Fit studioKey shadow camera around model bbox
      const keyDir = new THREE.Vector3(0.65, 1.35, 0.8).normalize()
      this.studioKey.position.copy(center).addScaledVector(keyDir, diag * 1.8)
      this.studioKey.target.position.copy(center)
      this.studioKey.target.updateMatrixWorld()
      const cam = this.studioKey.shadow.camera
      cam.left = -sf.halfExtent
      cam.right = sf.halfExtent
      cam.top = sf.halfExtent
      cam.bottom = -sf.halfExtent
      cam.near = sf.near
      cam.far = sf.far
      cam.updateProjectionMatrix()
      this.studioKey.shadow.bias = sf.bias
      this.studioKey.shadow.normalBias = sf.normalBias

      // Fit strongest authored directional light for crisp scene-authored shadows
      if (useSceneLights && hasSceneDir && this.shadowsEnabled) {
        let strongest: THREE.DirectionalLight | null = null
        for (const l of this.sceneLights) {
          const d = l as THREE.DirectionalLight
          if (d.isDirectionalLight && (!strongest || d.intensity > strongest.intensity)) strongest = d
        }
        if (strongest) {
          strongest.updateWorldMatrix(true, false)
          const dir = new THREE.Vector3(0, 0, -1)
            .transformDirection(strongest.matrixWorld)
            .normalize()
          const worldPos = center.clone().addScaledVector(dir, -diag * 1.8)
          if (strongest.parent) {
            strongest.position.copy(strongest.parent.worldToLocal(worldPos.clone()))
            strongest.target.position.copy(strongest.parent.worldToLocal(center.clone()))
            if (!strongest.target.parent) strongest.parent.add(strongest.target)
            strongest.target.updateMatrixWorld()
          }
          strongest.castShadow = true
          strongest.shadow.mapSize.set(2048, 2048)
          const scam = strongest.shadow.camera
          scam.left = -sf.halfExtent
          scam.right = sf.halfExtent
          scam.top = sf.halfExtent
          scam.bottom = -sf.halfExtent
          scam.near = sf.near
          scam.far = sf.far
          scam.updateProjectionMatrix()
          strongest.shadow.bias = sf.bias
          strongest.shadow.normalBias = sf.normalBias
        }
      }
    }
    this.renderer.shadowMap.needsUpdate = true
  }

  setLightingMode(mode: ViewerLightingMode): void {
    this.lightingMode = mode
    this.applyLighting()
    this.requestRender()
  }

  setShadows(enabled: boolean): void {
    this.shadowsEnabled = enabled
    this.applyLighting()
    this.requestRender()
  }

  setExposureEv(ev: number): void {
    this.exposureEv = Math.max(-2.5, Math.min(2.5, ev))
    this.renderer.toneMappingExposure = Math.pow(2, this.exposureEv)
    this.requestRender()
  }

  private clearModel(): void {
    this.clearHover()
    this.selectedMesh = null
    this.restoreActiveEmissives()
    const disposedMats = new Set<THREE.Material>()
    this.modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.geometry) mesh.geometry.dispose()
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined
      const list = Array.isArray(mat) ? mat : mat ? [mat] : []
      for (const m of list) {
        if (!disposedMats.has(m)) {
          disposedMats.add(m)
          m.dispose()
        }
      }
    })
    this.modelRoot.clear()
    this.totalTris = 0
  }

  /** Remove the floor grid (if any) and free its GPU resources. */
  private removeGrid(): void {
    if (!this.grid) return
    this.scene.remove(this.grid)
    this.grid.geometry.dispose()
    ;(this.grid.material as THREE.Material).dispose()
    this.grid = null
  }

  /** Floor grid (pure maths in core/stage.ts): 10 mm cells, sized to the model. */
  private buildGrid(bbox: THREE.Box3): void {
    this.removeGrid()
    const size3 = new THREE.Vector3()
    bbox.getSize(size3)
    const g = stageGridMetrics([size3.x, size3.y, size3.z])
    this.grid = new THREE.GridHelper(g.size, g.divisions, GRID_MAJOR, GRID_MINOR)
    this.grid.position.y = bbox.min.y
    ;(this.grid.material as THREE.Material).transparent = true
    ;(this.grid.material as THREE.Material).opacity = 0.9
    this.scene.add(this.grid)
  }

  private frameCamera(bbox: THREE.Box3): void {
    const center = new THREE.Vector3()
    bbox.getCenter(center)
    const size3 = new THREE.Vector3()
    bbox.getSize(size3)
    // Pure mm maths (core/stage.ts) — H2: the 10 floor is 10 MILLIMETRES now
    // that loadGlb() normalises metre-valued GLBs to the mm stage.
    const f = stageFrameMetrics([size3.x, size3.y, size3.z], this.camera.fov)
    const dir = new THREE.Vector3(1, 0.75, 1).normalize()
    this.camera.position.copy(center).addScaledVector(dir, f.distance)
    this.camera.near = f.near
    this.camera.far = f.far
    this.camera.updateProjectionMatrix()
    this.controls.target.copy(center)
    // Scene-aware dolly clamps (Slice B): never dolly into the mesh, never
    // lose the scene beyond 12× the framing distance.
    this.controls.minDistance = f.minDistance
    this.controls.maxDistance = f.maxDistance
    this.controls.update()
    if (this.ctrlDebug()) {
      console.log('[sprue:ctrl] frame', {
        unit: 'mm',
        maxDimMm: Math.round(f.maxDim),
        distMm: Math.round(f.distance),
        minDistanceMm: Math.round(this.controls.minDistance),
        maxDistanceMm: Math.round(this.controls.maxDistance),
      })
    }
  }

  /** Re-frame the camera on the current model ("Reset View" button). */
  resetView(): void {
    if (this.disposed) return
    const bbox = new THREE.Box3().setFromObject(this.modelRoot)
    if (bbox.isEmpty()) return
    this.frameCamera(bbox)
    this.hasFramed = true
    this.requestRender()
  }

  /**
   * Normalized wheel dolly (Slice B). One standard notch ≈ 100 px deltaY in
   * PIXEL mode; LINE (≈3) and PAGE (≈viewport) modes are converted so the
   * step is identical on every input device — the old OrbitControls path
   * multiplied 0.95^(|deltaY·0.01|), which is ~dead in LINE mode.
   * Direction: wheel up (deltaY < 0) = closer. Step: 8%/notch, clamped to
   * ±4 notches per event. Distances clamp to the scene (set in frameCamera).
   */
  private handleWheel(ev: WheelEvent): void {
    if (this.disposed || this.modelRoot.children.length === 0) return
    ev.preventDefault()
    const px = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaMode === 2 ? ev.deltaY * 100 : ev.deltaY
    const notches = Math.max(-4, Math.min(4, px / 100))
    if (notches === 0) return
    const stepBase = ev.shiftKey ? 1.03 : 1.12
    const factor = Math.pow(stepBase, notches)
    const offset = this.camera.position.clone().sub(this.controls.target)
    const before = offset.length()
    const after = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, before * factor))
    if (after !== before) {
      this.camera.position.copy(this.controls.target).addScaledVector(offset.normalize(), after)
      this.controls.update()
      this.ensureLoop()
    }
    if (this.ctrlDebug()) {
      console.log('[sprue:ctrl] wheel', {
        deltaY: ev.deltaY,
        deltaMode: ev.deltaMode,
        px,
        notches,
        radiusBeforeMm: +before.toFixed(1),
        radiusAfterMm: +after.toFixed(1),
      })
    }
  }

  /** Console instrumentation gate: `?ctrl=debug` in the URL or window.__SPRUE_CTRL_DEBUG. */
  private ctrlDebug(): boolean {
    if ((globalThis as { __SPRUE_CTRL_DEBUG?: boolean }).__SPRUE_CTRL_DEBUG === true) return true
    return typeof location !== 'undefined' && location.search.includes('ctrl=debug')
  }

  /**
   * Clear the whole stage (model deletion): drops model and grid and forgets
   * the framing, so the next load auto-frames like a first load instead of
   * preserving a camera pointed at nothing.
   */
  clearStage(): void {
    if (this.disposed) return
    this.clearModel()
    this.sceneLights = []
    this.lastBbox = null
    this.removeGrid()
    this.removeShadowFloor()
    this.hasFramed = false
    this.modelKind = null
    this.requestRender()
  }

  /** What the stage currently shows ('glb' | 'stl' | null) — pane poll logic. */
  stageKind(): 'glb' | 'stl' | null {
    return this.modelKind
  }

  // ------------------------------------------------------------- pick/highlight

  private handlePick(ev: MouseEvent): void {
    if (this.downPos) {
      const dx = ev.clientX - this.downPos.x
      const dy = ev.clientY - this.downPos.y
      if (dx * dx + dy * dy > 25) return // dragged → orbit/pan, not a pick
    }
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndc = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(ndc, this.camera)
    const hits = this.raycaster.intersectObject(this.modelRoot, true)
    const hit = hits.find((h) => (h.object as THREE.Mesh).isMesh)
    if (!hit || !hit.face) {
      this.highlight(null)
      this.onPick?.(null)
      return
    }
    const mesh = hit.object as THREE.Mesh
    // world-space normal from the object-space face normal
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)
    const normal = hit.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    // nearest named ancestor = the part (GLB node names come from verb name args)
    const partName = this.resolvePartName(mesh)
    this.highlight(mesh)
    this.onPick?.({
      partName,
      // Stage is uniformly mm (H2): GLB was normalised ×MM_PER_M on load, STL
      // uploads are raw mm — hit.point needs no per-kind rescaling.
      pointGltf: [hit.point.x, hit.point.y, hit.point.z],
      normalGltf: [normal.x, normal.y, normal.z],
    })
  }

  // ------------------------------------------------------- M8a hover overlay

  private scheduleHover(ev: PointerEvent): void {
    // Skip continuous pointermove raycasting on mega-scenes (>600k tris); click picking still works.
    if (
      this.disposed ||
      this.interacting ||
      this.pressedKeys.size > 0 ||
      this.modelRoot.children.length === 0 ||
      this.totalTris > 600_000
    ) {
      return
    }
    this.pendingHoverEv = ev
    if (this.hoverRafId) return
    this.hoverRafId = requestAnimationFrame(() => {
      this.hoverRafId = 0
      const pending = this.pendingHoverEv
      this.pendingHoverEv = null
      if (pending && !this.disposed && !this.interacting) this.handleHover(pending)
    })
  }

  private handleHover(ev: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const ndc = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(ndc, this.camera)
    const hits = this.raycaster.intersectObject(this.modelRoot, true)
    const hit = hits.find((h) => (h.object as THREE.Mesh).isMesh)
    if (!hit || hit.faceIndex == null) {
      this.clearHover()
      return
    }
    const mesh = hit.object as THREE.Mesh
    const triKey = `${mesh.uuid}:${hit.faceIndex}`
    if (triKey === this.hoverTriKey) return
    this.hoverTriKey = triKey

    this.hoveredMesh = mesh
    this.applyEmissive()
    this.updateHoverOverlay(mesh, hit.faceIndex)
    this.renderer.domElement.style.cursor = 'pointer'
    this.requestRender()
  }

  private updateHoverOverlay(mesh: THREE.Mesh, faceIndex: number): void {
    this.disposeHoverOverlay()
    const posAttr = mesh.geometry.getAttribute('position')
    if (!posAttr) return
    const idxAttr = mesh.geometry.getIndex()
    const tris = collectCoplanarFaceTriangles(
      posAttr.array as ArrayLike<number>,
      idxAttr ? (idxAttr.array as ArrayLike<number>) : null,
      faceIndex,
      { maxAngleDeg: 50, maxTriangles: 2000 },
    )
    if (tris.length === 0) return

    const outPos = new Float32Array(tris.length * 9)
    const srcPos = posAttr.array as ArrayLike<number>
    const srcIdx = idxAttr ? (idxAttr.array as ArrayLike<number>) : null
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]!
      for (let c = 0; c < 3; c++) {
        const vi = (srcIdx ? Number(srcIdx[t * 3 + c]!) : t * 3 + c) * 3
        const dst = i * 9 + c * 3
        outPos[dst] = Number(srcPos[vi]!)
        outPos[dst + 1] = Number(srcPos[vi + 1]!)
        outPos[dst + 2] = Number(srcPos[vi + 2]!)
      }
    }
    const overlayGeo = new THREE.BufferGeometry()
    overlayGeo.setAttribute('position', new THREE.BufferAttribute(outPos, 3))
    const overlay = new THREE.Mesh(overlayGeo, this.hoverOverlayMat)
    overlay.matrixAutoUpdate = false
    mesh.updateWorldMatrix(true, false)
    overlay.matrix.copy(mesh.matrixWorld)
    overlay.renderOrder = 5
    this.scene.add(overlay)
    this.hoverOverlay = overlay
  }

  private disposeHoverOverlay(): void {
    if (!this.hoverOverlay) return
    this.scene.remove(this.hoverOverlay)
    this.hoverOverlay.geometry.dispose()
    this.hoverOverlay = null
  }

  private clearHover(): void {
    const hadHover = this.hoveredMesh !== null || this.hoverOverlay !== null || this.hoverTriKey !== ''
    this.hoverTriKey = ''
    this.hoveredMesh = null
    this.disposeHoverOverlay()
    if (this.renderer?.domElement) this.renderer.domElement.style.cursor = ''
    if (hadHover) {
      this.applyEmissive()
      this.requestRender()
    }
  }

  /** Walk up from a mesh to its nearest named ancestor (Naming Law). */
  private resolvePartName(mesh: THREE.Object3D): string | null {
    let node: THREE.Object3D | null = mesh
    while (node && node !== this.modelRoot) {
      if (node.name && node.name.length > 0) return node.name
      node = node.parent
    }
    return null
  }

  private restoreActiveEmissives(): void {
    for (const m of this.activeEmissiveMeshes) {
      const orig = this.origMaterials.get(m)
      if (orig) m.material = orig
      const cloned = this.clonedEmissiveMats.get(m)
      if (cloned) {
        const list = Array.isArray(cloned) ? cloned : [cloned]
        for (const c of list) c.dispose()
        this.clonedEmissiveMats.delete(m)
      }
    }
    this.activeEmissiveMeshes.clear()
  }

  /** O(1) hover/selection emissive: touches only the 1–2 active meshes instead of walking the full scene. */
  private applyEmissive(): void {
    this.restoreActiveEmissives()
    const targets: Array<{ mesh: THREE.Mesh; hex: number }> = []
    if (this.hoveredMesh && this.hoveredMesh !== this.selectedMesh) {
      targets.push({ mesh: this.hoveredMesh, hex: HOVER_EMISSIVE })
    }
    if (this.selectedMesh) {
      targets.push({ mesh: this.selectedMesh, hex: HIGHLIGHT_EMISSIVE })
    }
    for (const { mesh, hex } of targets) {
      if (!mesh.material) continue
      if (!this.origMaterials.has(mesh)) this.origMaterials.set(mesh, mesh.material)
      const orig = this.origMaterials.get(mesh)!
      const cloneOne = (mat: THREE.Material): THREE.Material => {
        const c = mat.clone()
        const std = c as THREE.MeshStandardMaterial
        if (std.emissive) std.emissive.setHex(hex)
        return c
      }
      const next = Array.isArray(orig) ? orig.map(cloneOne) : cloneOne(orig)
      this.clonedEmissiveMats.set(mesh, next)
      mesh.material = next
      this.activeEmissiveMeshes.add(mesh)
    }
  }

  /** Emissive-highlight the selected mesh (or clear when null). */
  highlight(mesh: THREE.Mesh | null): void {
    this.selectedMesh = mesh
    this.applyEmissive()
    this.requestRender()
  }

  /** Highlight by GLB node/mesh name (used by the parts list; matches grouped nodes). */
  highlightByName(name: string | null): void {
    if (!name) {
      this.highlight(null)
      return
    }
    let target: THREE.Mesh | null = null
    this.modelRoot.traverse((obj) => {
      const m = obj as THREE.Mesh
      if (m.isMesh && (m.name === name || this.resolvePartName(m) === name)) target = m
    })
    this.highlight(target)
  }

  setWireframe(on: boolean): void {
    this.modelRoot.traverse((obj) => {
      const m = obj as THREE.Mesh
      if (!m.isMesh) return
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial
        if ('wireframe' in std) std.wireframe = on
      }
    })
    this.requestRender()
  }

  /**
   * Render a 2x2 canonical contact sheet (3/4 Front, 3/4 Back, Side, Top) directly
   * from the live Three.js WebGL stage (<200 ms, 0 bytes on disk, WYSIWYG lighting)
   * and restore camera/controls/viewport size cleanly afterward.
   */
  renderContactSheet(tileSize = 448): string | null {
    if (this.disposed || this.modelRoot.children.length === 0) return null
    const box = new THREE.Box3().setFromObject(this.modelRoot)
    if (box.isEmpty()) return null

    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z, 20)
    const dist = maxDim * 1.95
    const dim = Math.max(256, Math.min(512, Math.trunc(tileSize)))
    const gap = 4

    const views: Array<{ label: string; offset: [number, number, number] }> = [
      { label: '3/4 Front', offset: [dist * 0.72, dist * 0.52, dist * 0.72] },
      { label: '3/4 Back', offset: [-dist * 0.72, dist * 0.52, -dist * 0.72] },
      { label: 'Side', offset: [dist * 1.05, dist * 0.25, 0] },
      { label: 'Top', offset: [0, dist * 1.15, dist * 0.08] },
    ]

    const prevPos = this.camera.position.clone()
    const prevQuat = this.camera.quaternion.clone()
    const prevTarget = this.controls.target.clone()
    const prevFov = this.camera.fov
    const prevAspect = this.camera.aspect
    const prevNear = this.camera.near
    const prevFar = this.camera.far
    const prevSize = new THREE.Vector2()
    this.renderer.getSize(prevSize)
    const prevPixelRatio = this.renderer.getPixelRatio()

    if (typeof document === 'undefined') return null
    const sheet = document.createElement('canvas')
    sheet.width = dim * 2 + gap
    sheet.height = dim * 2 + gap
    const sctx = sheet.getContext('2d')
    if (!sctx) return null
    sctx.fillStyle = '#14171c'
    sctx.fillRect(0, 0, sheet.width, sheet.height)

    try {
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(dim, dim, false)
      this.camera.aspect = 1
      this.camera.fov = 42
      this.camera.near = Math.max(0.2, maxDim * 0.002)
      this.camera.far = Math.max(20_000, maxDim * 30)
      this.camera.updateProjectionMatrix()

      for (let i = 0; i < views.length; i++) {
        const v = views[i]!
        this.camera.position.set(center.x + v.offset[0], center.y + v.offset[1], center.z + v.offset[2])
        this.camera.lookAt(center)
        this.renderer.render(this.scene, this.camera)
        const r = Math.floor(i / 2)
        const c = i % 2
        const x = c * (dim + gap)
        const y = r * (dim + gap)
        sctx.drawImage(this.renderer.domElement, x, y, dim, dim)
        sctx.font = 'bold 14px ui-monospace, monospace'
        const tw = sctx.measureText(v.label).width
        sctx.fillStyle = 'rgba(20, 23, 28, 0.78)'
        sctx.fillRect(x + 8, y + 8, tw + 12, 22)
        sctx.fillStyle = '#e8e2d5'
        sctx.fillText(v.label, x + 14, y + 24)
      }
      return sheet.toDataURL('image/jpeg', 0.80)
    } finally {
      this.renderer.setPixelRatio(prevPixelRatio)
      this.renderer.setSize(Math.max(1, prevSize.x), Math.max(1, prevSize.y), false)
      this.camera.aspect = prevAspect
      this.camera.fov = prevFov
      this.camera.near = prevNear
      this.camera.far = prevFar
      this.camera.updateProjectionMatrix()
      this.camera.position.copy(prevPos)
      this.camera.quaternion.copy(prevQuat)
      this.controls.target.copy(prevTarget)
      this.renderer.render(this.scene, this.camera)
    }
  }

  // ----------------------------------------------------------------- dispose

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.rafId)
    cancelAnimationFrame(this.renderRafId)
    cancelAnimationFrame(this.hoverRafId)
    this.loopActive = false
    this.pressedKeys.clear()
    this.renderer.domElement.removeEventListener('click', this.onClick)
    this.renderer.domElement.removeEventListener('dblclick', this.onDblClick)
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown)
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.removeEventListener('pointerleave', this.onPointerLeave)
    this.renderer.domElement.removeEventListener('wheel', this.onWheel)
    globalThis.removeEventListener?.('keydown', this.onKeyDown)
    globalThis.removeEventListener?.('keyup', this.onKeyUp)
    globalThis.removeEventListener?.('blur', this.onWindowBlur)
    globalThis.document?.removeEventListener?.('visibilitychange', this.onVisibilityChange)
    this.controls.removeEventListener('start', this.onControlsStart)
    this.controls.removeEventListener('end', this.onControlsEnd)
    this.controls.removeEventListener('change', this.onControlsChange)
    this.resizeObserver?.disconnect()
    this.controls.dispose()
    this.clearModel()
    this.hoverOverlayMat.dispose()
    this.removeGrid()
    this.removeShadowFloor()
    this.envTarget?.dispose()
    this.envTarget = null
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}