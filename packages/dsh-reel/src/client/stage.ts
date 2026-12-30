/**
 * ReelStage — imperative Three.js live diorama & cinematography player.
 *
 * Visual parity with SprueViewer (ACESFilmic, RoomEnvironment IBL, PCFSoftShadowMap,
 * normalized GLB lights, adaptive decade floor grid, WASD/Orbit) plus:
 * - Zero-bloat in-memory THREE.AnimationClip compilation (<5 ms) + __pivot auto-wrappers
 * - THREE.AnimationMixer 60 FPS playback with play/pause/scrub/loop/speed
 * - Free Orbit (default) <-> Director Cut camera mode with smooth user-takeover handoff
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js'
import { Sky } from 'three/addons/objects/Sky.js'
import { REEL_BACKGROUND_PRESETS, resolveBackgroundSpec } from '../core/background.ts'
import { parseGlbHierarchy, type ParsedGlbHierarchy } from '../core/cast.ts'
import { evaluateCameraAt } from '../core/camera.ts'
import { evaluateReelAt, quantizeReelTime, sand3dToGltfVec3 } from '../core/kinematics.ts'
import { computeSafeFrameGuide, computeSafeFramePreviewTileDims } from '../core/safe-frame.ts'
import type { ActionClipData, CameraMode, ReelBackgroundSpec, ReelSafeFrameMode, ReelSpec } from '../shared/types.ts'

const STAGE_BG = 0x14171c
const GRID_MINOR = 0x262c38
const GRID_MAJOR = 0x3a4150
const MM_PER_M = 1000
const CLIP_SAMPLE_HZ = 24

export interface ReelStageCallbacks {
  onTimeUpdate?: (tS: number, activeShotId: string | null) => void
  onCameraModeChange?: (mode: CameraMode) => void
  onPlayingChange?: (playing: boolean) => void
}

interface PivotEntry {
  wrapper: THREE.Group
  restPos: THREE.Vector3
  restQuat: THREE.Quaternion
}

interface SceneLightEntry {
  light: THREE.Light
  baseIntensity: number
  baseColor: THREE.Color
}

function stageGridMetrics(maxDimMm: number): { size: number; divisions: number } {
  const target = Math.max(100, maxDimMm * 2.4)
  const exp = Math.floor(Math.log10(target / 20))
  const cell = Math.max(10, Math.pow(10, exp))
  const divisions = Math.max(10, Math.min(100, Math.ceil(target / cell / 2) * 2))
  return { size: divisions * cell, divisions }
}

function eulerSand3dDegToThreeQuat(rotDeg: [number, number, number]): THREE.Quaternion {
  // Sand3D (X, Y, Z) -> glTF/Three (X, Z, -Y)
  const rad = Math.PI / 180
  const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rotDeg[0] * rad)
  const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, -1), rotDeg[1] * rad)
  const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotDeg[2] * rad)
  return qz.multiply(qy).multiply(qx)
}

export class ReelStage {
  private container: HTMLElement
  private callbacks: ReelStageCallbacks
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private modelRoot: THREE.Group
  private grid: THREE.GridHelper | null = null
  private envTarget: THREE.WebGLRenderTarget | null = null
  private bgTexture: THREE.Texture | null = null
  private skyDome: Sky | null = null
  private backgroundSpec: ReelBackgroundSpec = { ...REEL_BACKGROUND_PRESETS.workshop_grid }
  private backgroundKey = ''
  private bgLoadSeq = 0
  private activeRecorder: { stop: () => void; cancel: () => void } | null = null
  private studioHemi: THREE.HemisphereLight
  private studioKey: THREE.DirectionalLight
  private studioRim: THREE.DirectionalLight
  private studioAmbient: THREE.AmbientLight

  private hierarchy: ParsedGlbHierarchy | null = null
  private spec: ReelSpec | null = null
  private nodeByName = new Map<string, THREE.Object3D>()
  private pivots = new Map<string, PivotEntry>()
  private lightsByName = new Map<string, SceneLightEntry>()

  private mixer: THREE.AnimationMixer | null = null
  private activeAction: THREE.AnimationAction | null = null
  private playing = true
  private loop = true
  private speed = 1
  private currentTimeS = 0
  /** Optional live UI override for stop-motion tick rate (undefined = inherit spec.stepFps, null/0 = smooth 60 FPS). */
  private stepFpsOverride: number | null | undefined = undefined
  private hiddenNodes = new Set<THREE.Object3D>()
  private origMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  private overriddenMeshes = new Set<THREE.Mesh>()
  private bboxHiddenMeshes = new Set<THREE.Mesh>()
  private wireframeMatCache = new Map<string, THREE.MeshBasicMaterial>()
  private cageLineMatCache = new Map<string, THREE.LineBasicMaterial>()
  private unitBoxEdges: THREE.EdgesGeometry | null = null
  private bboxCageGroup: THREE.Group
  private cameraMode: CameraMode = 'free'
  private lastShotId: string | null = null
  private hasFramed = false
  private lastBbox: THREE.Box3 | null = null

  private rafId = 0
  private loopActive = false
  private interacting = false
  private idleFrames = 0
  private lastFrameMs = 0
  private lastHudEmitMs = 0
  private disposed = false
  private resizeObserver: ResizeObserver | null = null
  private pressedKeys = new Set<string>()
  private onKeyDown: (ev: KeyboardEvent) => void
  private onKeyUp: (ev: KeyboardEvent) => void
  private onWindowBlur: () => void
  private onVisibilityChange: () => void
  private onWheel: (ev: WheelEvent) => void
  private onControlsStart = (): void => {
    this.interacting = true
    if (this.cameraMode === 'director') {
      this.cameraMode = 'free'
      this.callbacks.onCameraModeChange?.('free')
    }
    this.ensureLoop()
  }
  private onControlsEnd = (): void => {
    this.interacting = false
    this.ensureLoop()
  }
  private onControlsChange = (): void => {
    this.ensureLoop()
  }

  constructor(container: HTMLElement, callbacks: ReelStageCallbacks = {}) {
    this.container = container
    this.callbacks = callbacks

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'default' })
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio ?? 1, 1.5))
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

    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer)
      this.envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04)
      this.scene.environment = this.envTarget.texture
      this.scene.environmentIntensity = 0.5
      pmrem.dispose()
    } catch {
      /* safe fallback */
    }

    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 100_000)
    this.camera.position.set(1200, 900, 1200)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.16
    this.controls.rotateSpeed = 1.1
    this.controls.enableZoom = false
    this.controls.addEventListener('start', this.onControlsStart)
    this.controls.addEventListener('end', this.onControlsEnd)
    this.controls.addEventListener('change', this.onControlsChange)

    this.studioHemi = new THREE.HemisphereLight(0xdce8ff, 0x262932, 0.85)
    this.studioKey = new THREE.DirectionalLight(0xfff6ea, 1.35)
    this.studioKey.position.set(2000, 3200, 1800)
    this.studioKey.castShadow = true
    this.studioKey.shadow.mapSize.set(2048, 2048)
    this.studioKey.shadow.bias = -0.0005
    this.studioRim = new THREE.DirectionalLight(0x9ec0ff, 0.45)
    this.studioRim.position.set(-2000, 1400, -1800)
    this.studioAmbient = new THREE.AmbientLight(0xffffff, 0.22)
    this.scene.add(this.studioHemi, this.studioKey, this.studioRim, this.studioAmbient)

    this.modelRoot = new THREE.Group()
    this.modelRoot.name = '__reel_model_root'
    this.scene.add(this.modelRoot)

    this.bboxCageGroup = new THREE.Group()
    this.bboxCageGroup.name = '__reel_bbox_cages'
    this.scene.add(this.bboxCageGroup)

    this.onWheel = (ev: WheelEvent) => {
      ev.preventDefault()
      if (this.cameraMode === 'director') {
        this.cameraMode = 'free'
        this.callbacks.onCameraModeChange?.('free')
      }
      const modeScale = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 120 : 1
      const notches = Math.max(-4, Math.min(4, (ev.deltaY * modeScale) / 100))
      const factor = Math.pow(1.09, notches)
      const offset = this.camera.position.clone().sub(this.controls.target)
      const nextLen = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, offset.length() * factor))
      offset.setLength(nextLen)
      this.camera.position.copy(this.controls.target).add(offset)
      this.controls.update()
      this.ensureLoop()
    }
    this.renderer.domElement.addEventListener('wheel', this.onWheel, { passive: false })

    this.onKeyDown = (ev: KeyboardEvent) => {
      const k = ev.key.toLowerCase()
      if (['w', 'a', 's', 'd', 'q', 'e', 'shift'].includes(k)) {
        this.pressedKeys.add(k)
        if (this.cameraMode === 'director') {
          this.cameraMode = 'free'
          this.callbacks.onCameraModeChange?.('free')
        }
        this.ensureLoop()
      } else if (ev.code === 'Space' && document.activeElement === this.renderer.domElement) {
        ev.preventDefault()
        this.setPlaying(!this.playing)
      }
    }
    this.onKeyUp = (ev: KeyboardEvent) => {
      this.pressedKeys.delete(ev.key.toLowerCase())
    }
    this.onWindowBlur = () => {
      this.pressedKeys.clear()
    }
    this.onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden && !this.activeRecorder) {
        cancelAnimationFrame(this.rafId)
        this.loopActive = false
        this.pressedKeys.clear()
      } else {
        this.ensureLoop()
      }
    }
    this.renderer.domElement.addEventListener('keydown', this.onKeyDown)
    this.renderer.domElement.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onWindowBlur)
    document.addEventListener('visibilitychange', this.onVisibilityChange)

    this.resize()
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(container)
    }

    this.lastFrameMs = performance.now()
    this.ensureLoop()
  }

  /** Demand-driven rAF wake: protects GPU by sleeping at 0% draw when paused, idle, or tab-hidden. */
  private ensureLoop(): void {
    if (this.disposed || this.loopActive) return
    if (typeof document !== 'undefined' && document.hidden && !this.activeRecorder) return
    this.loopActive = true
    this.idleFrames = 0
    this.lastFrameMs = performance.now()
    this.rafId = requestAnimationFrame(this.tick)
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.ensureLoop()
  }

  async loadGlb(buffer: ArrayBuffer): Promise<void> {
    if (this.disposed) return
    this.hierarchy = parseGlbHierarchy(buffer)

    const loader = new GLTFLoader()
    const gltf = await new Promise<{ scene: THREE.Group }>((resolveGltf, rejectGltf) => {
      loader.parse(buffer.slice(0), '', resolveGltf, rejectGltf)
    })
    if (this.disposed) return

    this.clearModel()

    const root = gltf.scene
    root.scale.setScalar(MM_PER_M)
    this.modelRoot.add(root)
    this.modelRoot.updateMatrixWorld(true)

    // Index named nodes (including unwrapped generic-root paths matching cast.ts & dot-stripped GLTFLoader names) & normalize GLB punctual lights
    let hasSceneLights = false
    const genericRoots = new Set(['scene', 'root', 'world', 'stage', 'wunderkammer_scene'])
    const indexNode = (key: string, obj: THREE.Object3D) => {
      if (!key) return
      if (!this.nodeByName.has(key)) this.nodeByName.set(key, obj)
      if (key.includes('.')) {
        const sanitized = key.replace(/\./g, '')
        if (sanitized && !this.nodeByName.has(sanitized)) this.nodeByName.set(sanitized, obj)
      }
    }
    const walk = (obj: THREE.Object3D, parentPath: string) => {
      const n = obj.name?.trim() || ''
      const path = n ? (parentPath ? `${parentPath}/${n}` : n) : parentPath
      if (n) {
        indexNode(path, obj)
        const slashIdx = path.indexOf('/')
        if (slashIdx > 0 && genericRoots.has(path.slice(0, slashIdx).toLowerCase())) {
          const unwrapped = path.slice(slashIdx + 1)
          indexNode(unwrapped, obj)
        }
        indexNode(n, obj)
      }
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh
        mesh.castShadow = true
        mesh.receiveShadow = true
      }
      if ((obj as THREE.Light).isLight) {
        hasSceneLights = true
        const light = obj as THREE.Light
        if ((light as THREE.PointLight).isPointLight || (light as THREE.SpotLight).isSpotLight) {
          light.intensity *= MM_PER_M * MM_PER_M * 0.001
        } else if ((light as THREE.DirectionalLight).isDirectionalLight) {
          light.intensity = Math.min(4, light.intensity * 0.35)
        }
        const lightKey = n || light.name || `light_${this.lightsByName.size}`
        this.lightsByName.set(lightKey, {
          light,
          baseIntensity: light.intensity,
          baseColor: light.color.clone(),
        })
      }
      for (const child of obj.children) walk(child, path)
    }
    walk(root, '')

    // Tone down studio rig when scene brings its own punctual lights
    const rigScale = hasSceneLights ? 0.32 : 1.0
    this.studioHemi.intensity = 0.85 * rigScale
    this.studioKey.intensity = 1.35 * rigScale
    this.studioRim.intensity = 0.45 * rigScale
    this.studioAmbient.intensity = 0.22 * rigScale

    // Compute stage bbox, adaptive decade floor grid, and shadow frustum
    const box = new THREE.Box3().setFromObject(this.modelRoot)
    if (!box.isEmpty()) {
      this.lastBbox = box
      const size = box.getSize(new THREE.Vector3())
      const center = box.getCenter(new THREE.Vector3())
      const maxDim = Math.max(size.x, size.y, size.z, 100)

      const gm = stageGridMetrics(maxDim)
      this.grid = new THREE.GridHelper(gm.size, gm.divisions, GRID_MAJOR, GRID_MINOR)
      this.grid.position.set(center.x, box.min.y, center.z)
      this.grid.visible = Boolean(this.backgroundSpec.showGrid)
      this.scene.add(this.grid)

      // Fit directional shadow frustum to scene
      const r = maxDim * 0.85
      this.studioKey.position.set(center.x + maxDim * 1.1, center.y + maxDim * 1.6, center.z + maxDim * 0.9)
      this.studioKey.target.position.copy(center)
      this.studioKey.target.updateMatrixWorld()
      const cam = this.studioKey.shadow.camera
      cam.left = -r
      cam.right = r
      cam.top = r
      cam.bottom = -r
      cam.near = Math.max(1, maxDim * 0.05)
      cam.far = maxDim * 6
      cam.updateProjectionMatrix()

      if (!this.hasFramed) {
        this.resetView()
        this.hasFramed = true
      }
    }

    if (this.spec) {
      this.compileReel(this.effectiveSpec()!)
    }
  }

  private clearModel(): void {
    if (this.mixer) {
      this.mixer.stopAllAction()
      this.mixer = null
      this.activeAction = null
    }
    this.nodeByName.clear()
    this.pivots.clear()
    this.lightsByName.clear()
    this.hiddenNodes.clear()
    this.origMaterials.clear()
    this.overriddenMeshes.clear()
    this.bboxHiddenMeshes.clear()
    this.clearBboxCages()
    if (this.grid) {
      this.scene.remove(this.grid)
      this.grid.dispose()
      this.grid = null
    }
    while (this.modelRoot.children.length > 0) {
      const child = this.modelRoot.children[0]!
      this.modelRoot.remove(child)
    }
  }

  private lookupNode(actorPath: string): THREE.Object3D | undefined {
    const nodeName = actorPath.includes('/') ? actorPath.slice(actorPath.lastIndexOf('/') + 1) : actorPath
    return (
      this.nodeByName.get(actorPath) ??
      this.nodeByName.get(actorPath.replace(/\./g, '')) ??
      this.nodeByName.get(nodeName) ??
      this.nodeByName.get(nodeName.replace(/\./g, ''))
    )
  }

  /**
   * Ensure a `__pivot_<name>` wrapper sits around `target` at its rest pivotMm
   * (in glTF stage mm) so rotations spin cleanly around the part's center/joint.
   */
  private ensurePivotWrapper(actorPath: string, pivotMmSand3d: [number, number, number]): PivotEntry | null {
    const existing = this.pivots.get(actorPath)
    if (existing) return existing

    const targetObj = this.lookupNode(actorPath)
    if (!targetObj || !targetObj.parent) return null

    const parent = targetObj.parent
    parent.updateMatrixWorld(true)
    const pivotStage = new THREE.Vector3(...sand3dToGltfVec3(pivotMmSand3d))
    const pivotLocalInParent = parent.worldToLocal(pivotStage.clone())

    const wrapper = new THREE.Group()
    wrapper.name = `__pivot_${actorPath.replace(/[^A-Za-z0-9_]/g, '_')}`
    wrapper.position.copy(pivotLocalInParent)
    parent.add(wrapper)
    wrapper.updateMatrixWorld(true)
    wrapper.attach(targetObj)

    const entry: PivotEntry = {
      wrapper,
      restPos: wrapper.position.clone(),
      restQuat: wrapper.quaternion.clone(),
    }
    this.pivots.set(actorPath, entry)
    return entry
  }

  private effectiveSpec(): ReelSpec | null {
    if (!this.spec) return null
    if (this.stepFpsOverride === undefined) return this.spec
    if (this.stepFpsOverride === null || this.stepFpsOverride <= 0) {
      const { stepFps: _drop, ...rest } = this.spec
      return rest
    }
    return { ...this.spec, stepFps: this.stepFpsOverride }
  }

  /** Apply a pure World/Stage skydome backdrop (never touches modelRoot or scene bbox). */
  setBackground(bg: ReelBackgroundSpec | null | undefined, opts?: { imageUrl?: string }): void {
    const resolved = resolveBackgroundSpec(bg)
    const imageUrl = opts?.imageUrl
    const key = `${JSON.stringify(resolved)}|${imageUrl ?? ''}`
    this.backgroundSpec = resolved
    if (this.grid) {
      this.grid.visible = Boolean(resolved.showGrid)
    }
    if (key === this.backgroundKey) return
    this.backgroundKey = key
    const loadSeq = ++this.bgLoadSeq

    // Dispose previous sky/background resources
    if (this.skyDome) {
      this.scene.remove(this.skyDome)
      this.skyDome.geometry.dispose()
      ;(this.skyDome.material as THREE.Material).dispose()
      this.skyDome = null
    }
    if (this.bgTexture) {
      this.bgTexture.dispose()
      this.bgTexture = null
    }

    const applyBgRotation = (deg: number) => {
      const rad = THREE.MathUtils.degToRad(deg)
      if ((this.scene as any).backgroundRotation) {
        ;(this.scene as any).backgroundRotation.set(0, rad, 0)
      }
      if ((this.scene as any).environmentRotation) {
        ;(this.scene as any).environmentRotation.set(0, rad, 0)
      }
    }
    applyBgRotation(resolved.rotationDeg ?? 0)

    const rebuildRoomEnv = (intensity: number) => {
      try {
        const pmrem = new THREE.PMREMGenerator(this.renderer)
        const nextEnv = pmrem.fromScene(new RoomEnvironment(), 0.04)
        this.envTarget?.dispose()
        this.envTarget = nextEnv
        this.scene.environment = nextEnv.texture
        this.scene.environmentIntensity = intensity
        pmrem.dispose()
      } catch {
        /* safe fallback */
      }
    }

    const strength = resolved.strength ?? 1.0

    if (resolved.mode === 'sky') {
      const configureSky = (skyObj: Sky) => {
        const u = skyObj.material.uniforms as Record<string, { value: any }>
        const elDeg = resolved.sunElevationDeg ?? 28
        const azDeg = (resolved.sunAzimuthDeg ?? 210) + (resolved.rotationDeg ?? 0)
        if (u.turbidity) u.turbidity.value = resolved.turbidity ?? 3.0
        if (u.rayleigh) u.rayleigh.value = elDeg < 16 ? 2.5 : 1.35
        if (u.mieCoefficient) u.mieCoefficient.value = 0.005
        if (u.mieDirectionalG) u.mieDirectionalG.value = 0.82
        if (u.sunPosition) {
          const phi = THREE.MathUtils.degToRad(90 - Math.max(-5, Math.min(89, elDeg)))
          const theta = THREE.MathUtils.degToRad(azDeg)
          const sun = new THREE.Vector3().setFromSphericalCoords(1, phi, theta)
          u.sunPosition.value.copy(sun)
        }
      }

      const sky = new Sky()
      configureSky(sky)
      sky.scale.setScalar(Math.max(20_000, this.camera.far * 0.5))
      sky.material.depthWrite = false
      sky.renderOrder = -1000
      sky.frustumCulled = false
      sky.position.copy(this.camera.position)
      this.skyDome = sky
      this.scene.add(sky)
      this.scene.background = null
      this.renderer.toneMappingExposure = Math.max(0.6, Math.min(1.45, 0.9 * strength))

      try {
        const pmrem = new THREE.PMREMGenerator(this.renderer)
        const envScene = new THREE.Scene()
        const envSky = new Sky()
        configureSky(envSky)
        envSky.scale.setScalar(1000)
        envScene.add(envSky)
        const nextEnv = pmrem.fromScene(envScene, 0.04)
        this.envTarget?.dispose()
        this.envTarget = nextEnv
        this.scene.environment = nextEnv.texture
        this.scene.environmentIntensity = Math.max(0.22, Math.min(1.1, 0.55 * strength))
        envSky.geometry.dispose()
        ;(envSky.material as THREE.Material).dispose()
        pmrem.dispose()
      } catch {
        rebuildRoomEnv(0.5)
      }
      return
    }

    if (resolved.mode === 'hdri' && imageUrl) {
      this.renderer.toneMappingExposure = Math.max(0.55, Math.min(1.6, 1.0 * strength))
      const isHdr = Boolean(resolved.hdriPath?.toLowerCase().endsWith('.hdr'))
      const onTexLoaded = (tex: THREE.Texture) => {
        if (this.disposed || loadSeq !== this.bgLoadSeq) {
          tex.dispose()
          return
        }
        tex.mapping = THREE.EquirectangularReflectionMapping
        if (!isHdr) tex.colorSpace = THREE.SRGBColorSpace
        this.bgTexture?.dispose()
        this.bgTexture = tex
        this.scene.background = tex
        try {
          const pmrem = new THREE.PMREMGenerator(this.renderer)
          const nextEnv = pmrem.fromEquirectangular(tex)
          this.envTarget?.dispose()
          this.envTarget = nextEnv
          this.scene.environment = nextEnv.texture
          this.scene.environmentIntensity = Math.max(0.25, Math.min(1.4, 0.7 * strength))
          pmrem.dispose()
        } catch {
          rebuildRoomEnv(0.55)
        }
      }
      if (isHdr) {
        new RGBELoader().load(imageUrl, onTexLoaded, undefined, () => {
          if (loadSeq === this.bgLoadSeq) rebuildRoomEnv(0.5)
        })
      } else {
        new THREE.TextureLoader().load(imageUrl, onTexLoaded, undefined, () => {
          if (loadSeq === this.bgLoadSeq) rebuildRoomEnv(0.5)
        })
      }
      return
    }

    if (resolved.mode === 'gradient' && typeof document !== 'undefined') {
      const w = 2048
      const h = 1024
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx2d = canvas.getContext('2d')
      if (ctx2d) {
        const grad = ctx2d.createLinearGradient(0, 0, 0, h)
        grad.addColorStop(0.0, resolved.topColor ?? '#1b2b4a')
        grad.addColorStop(0.47, resolved.horizonColor ?? '#d49a6a')
        grad.addColorStop(0.55, resolved.horizonColor ?? '#d49a6a')
        grad.addColorStop(1.0, resolved.bottomColor ?? '#1a1c22')
        ctx2d.fillStyle = grad
        ctx2d.fillRect(0, 0, w, h)

        let seed = 421337
        const rand = () => {
          seed = (seed + 0x6d2b79f5) >>> 0
          let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }

        // Tilted 360° Milky Way galactic band + nebula dust
        if (resolved.milkyWay) {
          ctx2d.save()
          ctx2d.globalCompositeOperation = 'screen'
          for (let i = 0; i < 140; i++) {
            const u = rand()
            const theta = u * Math.PI * 2
            const bandCenterY = h * (0.28 + 0.16 * Math.sin(theta + 0.65))
            const spread = (rand() - 0.5) * h * 0.13
            const cx = u * w
            const cy = Math.max(24, Math.min(h * 0.48, bandCenterY + spread))
            const rx = 45 + rand() * 140
            const ry = 18 + rand() * 54
            const rg = ctx2d.createRadialGradient(cx, cy, 0, cx, cy, rx)
            const warmCore = Math.sin(theta + 0.65) > 0.25 && rand() > 0.55
            const col = warmCore ? '185,155,215' : '110,145,220'
            const a = 0.03 + rand() * 0.055
            rg.addColorStop(0, `rgba(${col},${a.toFixed(3)})`)
            rg.addColorStop(1, `rgba(${col},0)`)
            ctx2d.fillStyle = rg
            ctx2d.beginPath()
            ctx2d.ellipse(cx, cy, rx, ry, 0.28 * Math.cos(theta + 0.65), 0, Math.PI * 2)
            ctx2d.fill()
            // Seamless wrap near seam x=0 / x=w
            if (cx < rx) {
              ctx2d.beginPath()
              ctx2d.ellipse(cx + w, cy, rx, ry, 0.28 * Math.cos(theta + 0.65), 0, Math.PI * 2)
              ctx2d.fill()
            } else if (cx > w - rx) {
              ctx2d.beginPath()
              ctx2d.ellipse(cx - w, cy, rx, ry, 0.28 * Math.cos(theta + 0.65), 0, Math.PI * 2)
              ctx2d.fill()
            }
          }
          ctx2d.restore()
        }

        // Procedural 360° starfield (+ dense Milky Way cluster stars when enabled)
        if (resolved.stars || resolved.milkyWay) {
          const density = resolved.starDensity ?? 1.0
          const count = Math.round(900 * density)
          for (let i = 0; i < count; i++) {
            const inBand = Boolean(resolved.milkyWay) && i > count * 0.55
            const u = rand()
            const sx = u * w
            const sy = inBand
              ? Math.max(
                  6,
                  Math.min(
                    h * 0.46,
                    h * (0.28 + 0.16 * Math.sin(u * Math.PI * 2 + 0.65)) + (rand() - 0.5) * h * 0.12,
                  ),
                )
              : rand() * (h * 0.47)
            const horizonFade = Math.max(0, Math.min(1, (h * 0.47 - sy) / (h * 0.11)))
            const bright = rand() > 0.92
            const alpha = (bright ? 0.72 + rand() * 0.28 : 0.25 + rand() * 0.6) * horizonFade
            const r = bright ? 1.8 + rand() * 1.0 : 0.7 + rand() * 0.85
            const tint = rand()
            ctx2d.fillStyle =
              tint > 0.72
                ? `rgba(205,226,255,${alpha.toFixed(2)})`
                : tint < 0.15
                  ? `rgba(255,228,196,${alpha.toFixed(2)})`
                  : `rgba(255,250,242,${alpha.toFixed(2)})`
            ctx2d.beginPath()
            ctx2d.arc(sx, sy, r, 0, Math.PI * 2)
            ctx2d.fill()
          }
        }

        // Soft 360° procedural clouds
        if ((resolved.clouds ?? 0) > 0.01) {
          const cov = Math.max(0, Math.min(1, resolved.clouds ?? 0))
          const isNight = Boolean(resolved.stars || resolved.milkyWay)
          const puffs = Math.round(45 + cov * 95)
          for (let i = 0; i < puffs; i++) {
            const cx = rand() * w
            const cy = h * (0.1 + rand() * 0.34)
            const rx = 55 + rand() * 165
            const ry = 12 + rand() * 34
            const a = (0.06 + rand() * 0.14) * cov
            const rgb = isNight ? '45,58,86' : '250,242,232'
            const rg = ctx2d.createRadialGradient(cx, cy, 0, cx, cy, rx)
            rg.addColorStop(0, `rgba(${rgb},${a.toFixed(3)})`)
            rg.addColorStop(1, `rgba(${rgb},0)`)
            ctx2d.fillStyle = rg
            ctx2d.beginPath()
            ctx2d.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
            ctx2d.fill()
            if (cx < rx) {
              ctx2d.beginPath()
              ctx2d.ellipse(cx + w, cy, rx, ry, 0, 0, Math.PI * 2)
              ctx2d.fill()
            } else if (cx > w - rx) {
              ctx2d.beginPath()
              ctx2d.ellipse(cx - w, cy, rx, ry, 0, 0, Math.PI * 2)
              ctx2d.fill()
            }
          }
        }

        // 90s-style 360° infinite distant horizon silhouette ring (pure equirect paint, zero geometry)
        const sil = resolved.horizonSilhouette
        if (sil && sil !== 'none') {
          const horizonY = h * 0.5
          const isNight = Boolean(resolved.stars || resolved.milkyWay)
          const layers =
            sil === 'mountains'
              ? [
                  { amp: h * 0.095, col: isNight ? 'rgba(14,20,38,0.68)' : 'rgba(42,48,66,0.55)', seedOff: 0.4 },
                  { amp: h * 0.062, col: isNight ? 'rgba(8,11,22,0.92)' : 'rgba(20,24,34,0.86)', seedOff: 2.1 },
                ]
              : sil === 'hills'
                ? [{ amp: h * 0.048, col: isNight ? 'rgba(10,14,26,0.88)' : 'rgba(26,32,42,0.82)', seedOff: 1.3 }]
                : [{ amp: h * 0.075, col: isNight ? 'rgba(8,11,20,0.94)' : 'rgba(22,26,36,0.88)', seedOff: 0.9 }]

          for (const layer of layers) {
            ctx2d.fillStyle = layer.col
            ctx2d.beginPath()
            ctx2d.moveTo(0, horizonY + h * 0.03)
            const steps = 256
            for (let s = 0; s <= steps; s++) {
              const u = s / steps
              const th = u * Math.PI * 2
              let elev = 0
              if (sil === 'mountains') {
                elev =
                  0.42 +
                  0.28 * Math.sin(th * 3 + layer.seedOff) +
                  0.18 * Math.abs(Math.sin(th * 7 + layer.seedOff * 1.7)) +
                  0.12 * Math.sin(th * 13 + layer.seedOff * 2.3)
              } else if (sil === 'hills') {
                elev =
                  0.45 +
                  0.32 * Math.sin(th * 2 + layer.seedOff) +
                  0.23 * Math.sin(th * 5 + layer.seedOff * 1.4)
              } else {
                // observatory: gentle ridge + crisp distant observatory dome silhouettes
                const dome1 = Math.exp(-Math.pow(((u - 0.22 + 1) % 1) * 28, 2)) * 0.55
                const dome2 = Math.exp(-Math.pow(((u - 0.68 + 1) % 1) * 34, 2)) * 0.42
                elev = 0.28 + 0.16 * Math.sin(th * 4 + layer.seedOff) + dome1 + dome2
              }
              const y = horizonY - Math.max(0.05, elev) * layer.amp
              ctx2d.lineTo(u * w, y)
            }
            ctx2d.lineTo(w, horizonY + h * 0.03)
            ctx2d.closePath()
            ctx2d.fill()
          }
        }
      }

      const tex = new THREE.CanvasTexture(canvas)
      tex.mapping = THREE.EquirectangularReflectionMapping
      tex.colorSpace = THREE.SRGBColorSpace
      this.bgTexture = tex
      this.scene.background = tex
      this.renderer.toneMappingExposure = 1.0

      try {
        const pmrem = new THREE.PMREMGenerator(this.renderer)
        const nextEnv = pmrem.fromEquirectangular(tex)
        this.envTarget?.dispose()
        this.envTarget = nextEnv
        this.scene.environment = nextEnv.texture
        this.scene.environmentIntensity = Math.max(0.25, Math.min(1.0, 0.55 * strength))
        pmrem.dispose()
      } catch {
        rebuildRoomEnv(0.5)
      }
      return
    }

    // 'solid', 'grid', or fallback
    this.renderer.toneMappingExposure = 1.0
    this.scene.background = new THREE.Color(resolved.topColor ?? STAGE_BG)
    rebuildRoomEnv(Math.max(0.25, Math.min(0.9, 0.5 * strength)))
    this.ensureLoop()
  }

  private actionClips: Record<string, ActionClipData> = {}

  setReel(
    spec: ReelSpec,
    sceneBackground?: ReelBackgroundSpec | null,
    opts?: { backgroundImageUrl?: string; actionClips?: Record<string, ActionClipData> },
  ): void {
    const prev = this.spec
    if (!prev || prev.name !== spec.name || (prev.stepFps ?? null) !== (spec.stepFps ?? null)) {
      this.stepFpsOverride = undefined
    }
    this.spec = spec
    this.actionClips = opts?.actionClips ?? {}
    this.loop = spec.loop
    if (spec.background !== undefined || sceneBackground !== undefined) {
      this.setBackground(resolveBackgroundSpec(spec.background, sceneBackground), {
        imageUrl: opts?.backgroundImageUrl,
      })
    }
    if (this.hierarchy && this.modelRoot.children.length > 0) {
      this.compileReel(this.effectiveSpec()!)
    }
    this.ensureLoop()
  }

  setStepFps(fps: number | null | undefined): void {
    this.stepFpsOverride = fps
    if (this.spec && this.hierarchy && this.modelRoot.children.length > 0) {
      this.compileReel(this.effectiveSpec()!)
    }
  }

  /**
   * Compile declarative ReelSpec into an in-memory THREE.AnimationClip (<5 ms)
   * and attach it to THREE.AnimationMixer. Uses THREE.InterpolateDiscrete when
   * `spec.stepFps > 0` for authentic stop-motion stepped holds.
   */
  private compileReel(spec: ReelSpec): void {
    if (!this.hierarchy) return
    const durationS = Math.max(0.1, spec.durationS)
    const stepFps =
      typeof spec.stepFps === 'number' && Number.isFinite(spec.stepFps) && spec.stepFps > 0
        ? Math.max(1, Math.min(60, spec.stepFps))
        : null

    // Reset any previously animated pivots & swap visibility back to rest pose
    for (const p of this.pivots.values()) {
      p.wrapper.position.copy(p.restPos)
      p.wrapper.quaternion.copy(p.restQuat)
    }
    for (const obj of this.hiddenNodes) {
      obj.visible = true
    }
    this.hiddenNodes.clear()

    // Build exact tick timestamps for stop-motion mode, or 24 Hz samples for smooth mode
    const times: number[] = []
    if (stepFps) {
      const totalTicks = Math.min(720, Math.max(2, Math.ceil(durationS * stepFps) + 1))
      const dt = durationS / (totalTicks - 1)
      const tickStep = 1 / stepFps
      if (Math.ceil(durationS * stepFps) + 1 <= 720) {
        for (let k = 0; k < totalTicks; k++) {
          times.push(Math.min(durationS, k * tickStep))
        }
      } else {
        for (let i = 0; i < totalTicks; i++) {
          times.push(i * dt)
        }
      }
    } else {
      const sampleCount = Math.min(480, Math.max(2, Math.ceil(durationS * CLIP_SAMPLE_HZ) + 1))
      for (let i = 0; i < sampleCount; i++) {
        times.push((durationS * i) / (sampleCount - 1))
      }
    }
    const sampleCount = times.length

    const sampledFrames = times.map((t) => evaluateReelAt(spec, this.hierarchy!, t, { actionClips: this.actionClips }))
    const animatedPaths = new Set<string>()
    const pivotByPathMm = new Map<string, [number, number, number]>()
    for (const frame of sampledFrames) {
      for (const [path, pose] of frame.actors) {
        if (pose.localMoved) {
          animatedPaths.add(path)
          if (!pivotByPathMm.has(path)) {
            pivotByPathMm.set(path, pose.pivotMm)
          }
        }
      }
    }

    // Sort top-down by hierarchy depth so parent __pivot wrappers are created before child wrappers
    const sortedPaths = [...animatedPaths].sort((a, b) => a.split('/').length - b.split('/').length)

    const posBuffers = new Map<string, number[]>()
    const quatBuffers = new Map<string, number[]>()
    const scaleBuffers = new Map<string, number[]>()
    const pivotByPath = new Map<string, PivotEntry>()

    for (const path of sortedPaths) {
      const node = this.hierarchy.byName.get(path)
      if (!node) continue
      const pivot = this.ensurePivotWrapper(path, pivotByPathMm.get(path) ?? node.centerMm)
      if (pivot) {
        pivotByPath.set(path, pivot)
        posBuffers.set(path, [])
        quatBuffers.set(path, [])
        scaleBuffers.set(path, [])
      }
    }

    // Sample local transforms into flat keyframe track arrays (Three.js scene graph composes FK naturally)
    // Precompute rest world orientation & scale of each wrapper's parent so world-space Sand3D
    // offsets and `ar.axis` rotations transform cleanly into rotated wrapper local space.
    this.modelRoot.updateMatrixWorld(true)
    const parentFrameByPath = new Map<
      string,
      { invWorldQuat: THREE.Quaternion; worldQuat: THREE.Quaternion; sx: number; sy: number; sz: number }
    >()
    for (const [path, pivot] of pivotByPath) {
      const parentObj = pivot.wrapper.parent
      const worldQuat = parentObj ? parentObj.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()
      const invWorldQuat = worldQuat.clone().invert()
      const parentScale = parentObj ? parentObj.getWorldScale(new THREE.Vector3()) : new THREE.Vector3(1, 1, 1)
      parentFrameByPath.set(path, {
        worldQuat,
        invWorldQuat,
        sx: Math.abs(parentScale.x) > 1e-6 ? parentScale.x : 1,
        sy: Math.abs(parentScale.y) > 1e-6 ? parentScale.y : 1,
        sz: Math.abs(parentScale.z) > 1e-6 ? parentScale.z : 1,
      })
    }

    for (let i = 0; i < sampleCount; i++) {
      const frame = sampledFrames[i]!
      for (const [path, pivot] of pivotByPath) {
        const pose = frame.actors.get(path)
        const pf = parentFrameByPath.get(path)!
        const offsetGltf = pose ? sand3dToGltfVec3(pose.offsetMm) : [0, 0, 0]
        const offsetLocal = new THREE.Vector3(offsetGltf[0]!, offsetGltf[1]!, offsetGltf[2]!).applyQuaternion(
          pf.invWorldQuat,
        )
        posBuffers.get(path)!.push(
          pivot.restPos.x + offsetLocal.x / pf.sx,
          pivot.restPos.y + offsetLocal.y / pf.sy,
          pivot.restPos.z + offsetLocal.z / pf.sz,
        )
        const qWorldDelta = pose ? eulerSand3dDegToThreeQuat(pose.rotationDeg) : new THREE.Quaternion()
        if (pose?.axisRotations && pose.axisRotations.length > 0) {
          for (const ar of pose.axisRotations) {
            if (ar.deg === 0) continue
            const axGltf = sand3dToGltfVec3(ar.axis)
            const v = new THREE.Vector3(axGltf[0], axGltf[1], axGltf[2])
            if (v.lengthSq() > 1e-10) {
              v.normalize()
              qWorldDelta.multiply(new THREE.Quaternion().setFromAxisAngle(v, (ar.deg * Math.PI) / 180))
            }
          }
        }
        // Conjugate world-space delta rotation into parent-local frame: qLocal = Q_parent^-1 * qWorldDelta * Q_parent
        const qLocalDelta = pf.invWorldQuat.clone().multiply(qWorldDelta).multiply(pf.worldQuat)
        const q = qLocalDelta.multiply(pivot.restQuat)
        quatBuffers.get(path)!.push(q.x, q.y, q.z, q.w)
        const sc = pose ? pose.scale : 1
        scaleBuffers.get(path)!.push(sc, sc, sc)
      }
    }

    const interp = stepFps ? THREE.InterpolateDiscrete : THREE.InterpolateLinear
    const tracks: THREE.KeyframeTrack[] = []
    for (const [path, pivot] of pivotByPath) {
      const wName = pivot.wrapper.name
      tracks.push(new THREE.VectorKeyframeTrack(`${wName}.position`, times, posBuffers.get(path)!, interp))
      tracks.push(new THREE.QuaternionKeyframeTrack(`${wName}.quaternion`, times, quatBuffers.get(path)!, interp))
      const sb = scaleBuffers.get(path)!
      if (sb.some((v) => Math.abs(v - 1) > 1e-5)) {
        tracks.push(new THREE.VectorKeyframeTrack(`${wName}.scale`, times, sb, interp))
      }
    }

    if (this.mixer) {
      this.mixer.stopAllAction()
    }
    this.mixer = new THREE.AnimationMixer(this.modelRoot)
    const clip = new THREE.AnimationClip(`reel_${spec.name}`, durationS, tracks)
    this.activeAction = this.mixer.clipAction(clip)
    this.activeAction.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
    this.activeAction.clampWhenFinished = !this.loop
    this.activeAction.play()

    this.currentTimeS = Math.min(this.currentTimeS, durationS)
    const tEval = quantizeReelTime(spec, this.currentTimeS).tS
    this.mixer.setTime(tEval)
    this.applyDynamicFrame(tEval)
  }

  private applyDynamicFrame(rawTS: number): void {
    const spec = this.effectiveSpec()
    if (!spec || !this.hierarchy) return
    const tS = quantizeReelTime(spec, rawTS).tS
    const frame = evaluateReelAt(spec, this.hierarchy, tS, { actionClips: this.actionClips })

    // Apply `swap` / `hide` visibility toggles
    for (const obj of this.hiddenNodes) {
      obj.visible = true
    }
    this.hiddenNodes.clear()
    for (const mesh of this.bboxHiddenMeshes) {
      mesh.visible = true
    }
    this.bboxHiddenMeshes.clear()
    for (const mesh of this.overriddenMeshes) {
      const orig = this.origMaterials.get(mesh)
      if (orig) mesh.material = orig
    }
    this.overriddenMeshes.clear()
    this.clearBboxCages()

    // Process top-down by path depth so child `style: "solid"` overrides cleanly restore over wireframed parents
    const sortedActorEntries = [...frame.actors.entries()].sort(
      (a, b) => a[0].split('/').length - b[0].split('/').length,
    )
    for (const [path, pose] of sortedActorEntries) {
      const obj = this.lookupNode(path)
      if (!pose.visible) {
        if (obj) {
          obj.visible = false
          this.hiddenNodes.add(obj)
        }
        continue
      }
      if (pose.ownMaterialState === 'solid' && obj) {
        const restoreMesh = (m: THREE.Mesh) => {
          const orig = this.origMaterials.get(m)
          if (orig) m.material = orig
          this.overriddenMeshes.delete(m)
          if (this.bboxHiddenMeshes.has(m)) {
            m.visible = true
            this.bboxHiddenMeshes.delete(m)
          }
        }
        if ((obj as THREE.Mesh).isMesh) {
          restoreMesh(obj as THREE.Mesh)
        } else {
          obj.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) restoreMesh(child as THREE.Mesh)
          })
        }
        continue
      }
      if (pose.materialOverride) {
        const mo = pose.materialOverride
        if (obj) {
          const applyMeshOverride = (m: THREE.Mesh) => {
            if (!this.origMaterials.has(m)) this.origMaterials.set(m, m.material)
            if (mo.mode === 'bbox') {
              m.visible = false
              this.bboxHiddenMeshes.add(m)
            } else if (mo.mode === 'emissive') {
              m.material = this.getEmissiveMaterial(mo.color, mo.intensity ?? 3.5)
              this.overriddenMeshes.add(m)
            } else {
              m.material = this.getWireframeMaterial(mo.color, mo.opacity)
              this.overriddenMeshes.add(m)
            }
          }
          if ((obj as THREE.Mesh).isMesh) {
            applyMeshOverride(obj as THREE.Mesh)
          } else {
            obj.traverse((child) => {
              if ((child as THREE.Mesh).isMesh) applyMeshOverride(child as THREE.Mesh)
            })
          }
        }
        if (pose.materialCageRoot && (mo.mode === 'bbox' || mo.mode === 'wireframe_bbox')) {
          this.addBboxCage(pose.worldBboxMm, mo.color, mo.opacity)
        }
      }
    }

    // Apply light_cue intensity & color overrides
    for (const [name, entry] of this.lightsByName) {
      const lp = frame.lights.get(name)
      if (lp) {
        entry.light.intensity = entry.baseIntensity * lp.intensityScale
        if (lp.colorHex) entry.light.color.set(lp.colorHex)
        else entry.light.color.copy(entry.baseColor)
      } else {
        entry.light.intensity = entry.baseIntensity
        entry.light.color.copy(entry.baseColor)
      }
    }

    // Apply Director Cut camera rail when active
    if (this.cameraMode === 'director') {
      const camPose = evaluateCameraAt(spec, this.hierarchy, frame, tS)
      const eyeGltf = sand3dToGltfVec3(camPose.eyeMm)
      const targetGltf = sand3dToGltfVec3(camPose.targetMm)
      this.camera.position.set(eyeGltf[0], eyeGltf[1], eyeGltf[2])
      this.controls.target.set(targetGltf[0], targetGltf[1], targetGltf[2])
      if (Math.abs(this.camera.fov - camPose.fovDeg) > 0.1) {
        this.camera.fov = camPose.fovDeg
        this.camera.updateProjectionMatrix()
      }
      this.camera.lookAt(this.controls.target)
      this.lastShotId = camPose.shotId
    } else {
      const camPose = evaluateCameraAt(spec, this.hierarchy, frame, tS)
      this.lastShotId = camPose.shotId
    }
  }

  private applyKeyboardFly(dtS: number): void {
    if (this.pressedKeys.size === 0 || this.cameraMode !== 'free') return
    const dist = this.camera.position.distanceTo(this.controls.target)
    const speedMmPerS = Math.max(200, dist * 0.75) * (this.pressedKeys.has('shift') ? 2.5 : 1)
    const step = speedMmPerS * dtS
    const fwd = new THREE.Vector3()
    this.camera.getWorldDirection(fwd)
    const right = new THREE.Vector3().crossVectors(fwd, this.camera.up).normalize()
    const move = new THREE.Vector3()
    if (this.pressedKeys.has('w')) move.addScaledVector(fwd, step)
    if (this.pressedKeys.has('s')) move.addScaledVector(fwd, -step)
    if (this.pressedKeys.has('d')) move.addScaledVector(right, step)
    if (this.pressedKeys.has('a')) move.addScaledVector(right, -step)
    if (this.pressedKeys.has('e')) move.y += step
    if (this.pressedKeys.has('q')) move.y -= step
    if (move.lengthSq() > 0) {
      this.camera.position.add(move)
      this.controls.target.add(move)
    }
  }

  private tick = (): void => {
    if (this.disposed) {
      this.loopActive = false
      return
    }
    if (typeof document !== 'undefined' && document.hidden && !this.activeRecorder) {
      this.loopActive = false
      return
    }
    const now = performance.now()
    const dtS = Math.min(0.1, (now - this.lastFrameMs) / 1000)
    this.lastFrameMs = now

    let activeMotion = false
    if (this.spec && this.playing) {
      activeMotion = true
      const durationS = Math.max(0.1, this.spec.durationS)
      let nextT = this.currentTimeS + dtS * this.speed
      if (this.loop) {
        nextT = ((nextT % durationS) + durationS) % durationS
      } else if (nextT >= durationS) {
        nextT = durationS
        this.playing = false
        this.callbacks.onPlayingChange?.(false)
      }
      this.currentTimeS = nextT
      const eff = this.effectiveSpec()!
      const tEval = quantizeReelTime(eff, this.currentTimeS).tS
      if (this.mixer) this.mixer.setTime(tEval)
      this.applyDynamicFrame(tEval)
    }

    let movedCam = false
    if (this.cameraMode === 'free') {
      const hadKeys = this.pressedKeys.size > 0
      this.applyKeyboardFly(dtS)
      movedCam = this.controls.update() || hadKeys
    }

    if (this.skyDome) {
      this.skyDome.position.copy(this.camera.position)
    }

    this.renderer.render(this.scene, this.camera)

    if (now - this.lastHudEmitMs > 60) {
      this.lastHudEmitMs = now
      this.callbacks.onTimeUpdate?.(this.currentTimeS, this.lastShotId)
    }

    if (activeMotion || movedCam || this.interacting || this.pressedKeys.size > 0 || this.activeRecorder) {
      this.idleFrames = 0
      this.rafId = requestAnimationFrame(this.tick)
      return
    }
    this.idleFrames += 1
    if (this.idleFrames > 6) {
      this.loopActive = false
      return
    }
    this.rafId = requestAnimationFrame(this.tick)
  }

  setPlaying(playing: boolean): void {
    this.playing = playing
    this.callbacks.onPlayingChange?.(playing)
    this.ensureLoop()
  }

  seek(tS: number): void {
    const eff = this.effectiveSpec()
    const durationS = Math.max(0.1, eff?.durationS ?? 12)
    this.currentTimeS = Math.max(0, Math.min(durationS, tS))
    const tEval = eff ? quantizeReelTime(eff, this.currentTimeS).tS : this.currentTimeS
    if (this.mixer) this.mixer.setTime(tEval)
    this.applyDynamicFrame(tEval)
    this.callbacks.onTimeUpdate?.(this.currentTimeS, this.lastShotId)
    this.ensureLoop()
  }

  setLoop(loop: boolean): void {
    this.loop = loop
    if (this.activeAction) {
      this.activeAction.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
      this.activeAction.clampWhenFinished = !loop
    }
  }

  setSpeed(speed: number): void {
    this.speed = Math.max(0.1, Math.min(4, speed))
  }

  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode
    this.callbacks.onCameraModeChange?.(mode)
    this.applyDynamicFrame(this.currentTimeS)
    this.ensureLoop()
  }

  /** Return current Free-Orbit / Director camera pose in Sand3D z-up mm for 1-click human angle capture. */
  getCameraHint(): {
    eyeMm: [number, number, number]
    targetMm: [number, number, number]
    azimuthDeg: number
    elevationDeg: number
    lensMm: number
  } {
    // Three.js / glTF (x, y, z) -> Sand3D (x, -z, y)
    const ep = this.camera.position
    const tp = this.controls.target
    const eyeMm: [number, number, number] = [Math.round(ep.x), Math.round(-ep.z), Math.round(ep.y)]
    const targetMm: [number, number, number] = [Math.round(tp.x), Math.round(-tp.z), Math.round(tp.y)]
    const dx = eyeMm[0] - targetMm[0]
    const dy = eyeMm[1] - targetMm[1]
    const dz = eyeMm[2] - targetMm[2]
    const horiz = Math.hypot(dx, dy)
    const azimuthDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI)
    const elevationDeg = Math.round((Math.atan2(dz, Math.max(1, horiz)) * 180) / Math.PI)
    const fovRad = (this.camera.fov * Math.PI) / 180
    const lensMm = Math.max(12, Math.min(200, Math.round(24 / (2 * Math.tan(fovRad / 2)))))
    return { eyeMm, targetMm, azimuthDeg, elevationDeg, lensMm }
  }

  /** Smoothly re-frame the Free-Orbit camera onto a named actor from the Logic Inspector. */
  focusActor(actorName: string): boolean {
    if (!this.hierarchy) return false
    const node = this.hierarchy.byName.get(actorName)
    if (!node) return false
    const c = sand3dToGltfVec3(node.centerMm)
    const dx = node.bboxMm.max[0] - node.bboxMm.min[0]
    const dy = node.bboxMm.max[1] - node.bboxMm.min[1]
    const dz = node.bboxMm.max[2] - node.bboxMm.min[2]
    const radius = Math.max(80, 0.5 * Math.hypot(dx, dy, dz))
    const dist = radius * 3.0
    this.controls.target.set(c[0], c[1], c[2])
    this.camera.position.set(c[0] + dist * 0.65, c[1] + dist * 0.42, c[2] + dist * 0.65)
    this.controls.update()
    if (this.cameraMode !== 'free') {
      this.cameraMode = 'free'
      this.callbacks.onCameraModeChange?.('free')
    }
    this.ensureLoop()
    return true
  }

  private getWireframeMaterial(color: string, opacity: number): THREE.MeshBasicMaterial {
    const key = `${color.toLowerCase()}:${opacity.toFixed(2)}`
    let mat = this.wireframeMatCache.get(key)
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(color),
        wireframe: true,
        transparent: opacity < 0.99,
        opacity,
      })
      this.wireframeMatCache.set(key, mat)
    }
    return mat
  }

  private getCageLineMaterial(color: string, opacity: number): THREE.LineBasicMaterial {
    const key = `${color.toLowerCase()}:${opacity.toFixed(2)}`
    let mat = this.cageLineMatCache.get(key)
    if (!mat) {
      mat = new THREE.LineBasicMaterial({
        color: new THREE.Color(color),
        transparent: opacity < 0.99,
        opacity,
      })
      this.cageLineMatCache.set(key, mat)
    }
    return mat
  }

  private emissiveMatCache = new Map<string, THREE.MeshStandardMaterial>()

  private getEmissiveMaterial(color: string, intensity: number): THREE.MeshStandardMaterial {
    const clamped = Math.max(0.05, Math.min(50, Number.isFinite(intensity) ? intensity : 3.5))
    const key = `${color.toLowerCase()}:${clamped.toFixed(2)}`
    let mat = this.emissiveMatCache.get(key)
    if (!mat) {
      const c = new THREE.Color(color)
      mat = new THREE.MeshStandardMaterial({
        color: c,
        emissive: c,
        emissiveIntensity: clamped,
        roughness: 0.25,
        metalness: 0.05,
      })
      this.emissiveMatCache.set(key, mat)
    }
    return mat
  }

  private clearBboxCages(): void {
    while (this.bboxCageGroup.children.length > 0) {
      this.bboxCageGroup.remove(this.bboxCageGroup.children[0]!)
    }
  }

  private addBboxCage(
    bboxMm: { min: [number, number, number]; max: [number, number, number] },
    color: string,
    opacity: number,
  ): void {
    if (!this.unitBoxEdges) {
      const boxGeo = new THREE.BoxGeometry(1, 1, 1)
      this.unitBoxEdges = new THREE.EdgesGeometry(boxGeo)
      boxGeo.dispose()
    }
    // Sand3D z-up (x, y, z) -> glTF/Three y-up (x, z, -y)
    const cx = (bboxMm.min[0] + bboxMm.max[0]) * 0.5
    const cy = (bboxMm.min[2] + bboxMm.max[2]) * 0.5
    const cz = -((bboxMm.min[1] + bboxMm.max[1]) * 0.5)
    const sx = Math.max(2, bboxMm.max[0] - bboxMm.min[0])
    const sy = Math.max(2, bboxMm.max[2] - bboxMm.min[2])
    const sz = Math.max(2, bboxMm.max[1] - bboxMm.min[1])
    const cage = new THREE.LineSegments(this.unitBoxEdges, this.getCageLineMaterial(color, opacity))
    cage.position.set(cx, cy, cz)
    cage.scale.set(sx, sy, sz)
    this.bboxCageGroup.add(cage)
  }

  /**
   * Render a ReelRenderPlan's frames directly on the live WebGL canvas (<300ms, 1:1 visual parity,
   * 0 bytes written to disk!) and return JPEG data URLs, restoring camera & playback state afterward.
   */
  renderSnapshotPlan(plan: {
    size?: number
    width?: number
    height?: number
    safeFrame?: ReelSafeFrameMode
    layout?: '2x2' | '3x3' | '4x2'
    frames: Array<{
      tS: number
      transforms?: Record<string, number[]>
      hidden?: string[]
      materials?: Record<string, { mode?: string; color?: string; opacity?: number }>
      bboxCages?: Array<{ bboxMm: { min: [number, number, number]; max: [number, number, number] }; color?: string; opacity?: number }>
      lights?: Record<string, { intensityScale: number; colorHex: string | null }>
      camera: { eyeMm: [number, number, number]; targetMm: [number, number, number]; fovDeg: number }
    }>
  }): string[] {
    if (!this.hierarchy || plan.frames.length === 0) return []
    const prevPlaying = this.playing
    const prevTime = this.currentTimeS
    const prevMode = this.cameraMode
    const prevPos = this.camera.position.clone()
    const prevQuat = this.camera.quaternion.clone()
    const prevFov = this.camera.fov
    const prevAspect = this.camera.aspect
    const prevSize = new THREE.Vector2()
    this.renderer.getSize(prevSize)
    const prevPixelRatio = this.renderer.getPixelRatio()

    const out: string[] = []
    const maxN = plan.layout === '3x3' ? 9 : plan.layout === '4x2' ? 8 : Math.min(9, plan.frames.length)
    const framesToRender = plan.frames.slice(0, maxN)
    const defaultDim = framesToRender.length > 4 ? 320 : 448
    const dim = Math.max(256, Math.min(512, Math.trunc(plan.size ?? defaultDim)))
    const drawSafeFrame = plan.safeFrame === '9:16'
    const safeDims = drawSafeFrame ? computeSafeFramePreviewTileDims(dim) : null
    const tileW =
      typeof plan.width === 'number' && plan.width >= 256
        ? Math.min(768, Math.trunc(plan.width))
        : (safeDims?.width ?? dim)
    const tileH =
      typeof plan.height === 'number' && plan.height >= 216
        ? Math.min(512, Math.trunc(plan.height))
        : (safeDims?.height ?? dim)

    // Composite up to 9 timestamps into ONE JPEG contact sheet (2x2, 4x2, or 3x3 motion filmstrip)
    const cols =
      framesToRender.length <= 1
        ? 1
        : plan.layout === '4x2'
          ? 4
          : framesToRender.length <= 4
            ? 2
            : 3
    const rows = Math.ceil(framesToRender.length / cols)
    const gap = framesToRender.length <= 1 ? 0 : 4
    let sheetCanvas: HTMLCanvasElement | null = null
    let sheetCtx: CanvasRenderingContext2D | null = null
    if (typeof document !== 'undefined' && (framesToRender.length > 1 || drawSafeFrame)) {
      sheetCanvas = document.createElement('canvas')
      sheetCanvas.width = cols * tileW + (cols - 1) * gap
      sheetCanvas.height = rows * tileH + (rows - 1) * gap
      sheetCtx = sheetCanvas.getContext('2d')
      if (sheetCtx) {
        sheetCtx.fillStyle = '#14171c'
        sheetCtx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height)
      }
    }
    const sand3dDeltaMatToThree = (m: number[]): THREE.Matrix4 => {
      // C * M * C^-1 where C maps Sand3D (x, y, z) -> glTF (x, z, -y)
      const out = new THREE.Matrix4()
      out.set(
        m[0]!, m[8]!, -m[4]!, m[12]!,
        m[2]!, m[10]!, -m[6]!, m[14]!,
        -m[1]!, -m[9]!, m[5]!, -m[13]!,
        0, 0, 0, 1,
      )
      return out
    }
    const genericRoots = new Set(['scene', 'root', 'world', 'stage', 'wunderkammer_scene'])
    const buildAncestorKeys = (obj: THREE.Object3D): string[] => {
      const chain: string[] = []
      let cur: THREE.Object3D | null = obj
      while (cur && cur !== this.modelRoot) {
        const n = cur.name?.trim() || ''
        if (n && !n.startsWith('__pivot_')) chain.push(n)
        cur = cur.parent
      }
      chain.reverse()
      if (chain.length >= 2 && genericRoots.has(chain[0]!.toLowerCase())) {
        chain.shift()
      }
      const keys: string[] = []
      for (let end = chain.length; end >= 1; end--) {
        const sub = chain.slice(0, end).join('/')
        if (!keys.includes(sub)) keys.push(sub)
        const leaf = chain[end - 1]!
        if (!keys.includes(leaf)) keys.push(leaf)
      }
      return keys
    }

    // Reset pivots to rest pose so we capture authoritative rest world matrices for direct plan.frames[i] application
    for (const p of this.pivots.values()) {
      p.wrapper.position.copy(p.restPos)
      p.wrapper.quaternion.copy(p.restQuat)
      p.wrapper.scale.set(1, 1, 1)
    }
    for (const obj of this.hiddenNodes) obj.visible = true
    this.hiddenNodes.clear()
    for (const m of this.bboxHiddenMeshes) m.visible = true
    this.bboxHiddenMeshes.clear()
    for (const m of this.overriddenMeshes) {
      const orig = this.origMaterials.get(m)
      if (orig) m.material = orig
    }
    this.overriddenMeshes.clear()
    this.clearBboxCages()
    this.modelRoot.updateMatrixWorld(true)

    const trackedObjs: Array<{
      obj: THREE.Object3D
      keys: string[]
      restWorld: THREE.Matrix4
      prevVisible: boolean
      prevAutoUpdate: boolean
    }> = []
    this.modelRoot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || (obj as THREE.Light).isLight) {
        trackedObjs.push({
          obj,
          keys: buildAncestorKeys(obj),
          restWorld: obj.matrixWorld.clone(),
          prevVisible: obj.visible,
          prevAutoUpdate: obj.matrixAutoUpdate,
        })
      }
    })

    try {
      this.playing = false
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(tileW, tileH, false)
      this.camera.aspect = tileW / tileH
      for (let i = 0; i < framesToRender.length; i++) {
        const fr = framesToRender[i]!
        // Apply authoritative server-evaluated plan.frames[i] directly (1:1 parity with Blender render-reel.py)
        const hiddenRaw = fr.hidden ?? []
        const hiddenSet = new Set<string>()
        for (const h of hiddenRaw) {
          hiddenSet.add(h)
          if (h.includes('.')) hiddenSet.add(h.replace(/\./g, ''))
        }
        const transformsMap = new Map<string, number[]>()
        for (const [k, mat] of Object.entries(fr.transforms ?? {})) {
          transformsMap.set(k, mat)
          if (k.includes('.')) transformsMap.set(k.replace(/\./g, ''), mat)
        }
        const materialsMap = new Map<string, any>()
        for (const [k, ov] of Object.entries(fr.materials ?? {})) {
          materialsMap.set(k, ov)
          if (k.includes('.')) materialsMap.set(k.replace(/\./g, ''), ov)
        }

        this.clearBboxCages()
        for (const entry of trackedObjs) {
          let isHidden = false
          let matchedMat: number[] | null = null
          let matchedOv: any = null
          for (const k of entry.keys) {
            if (hiddenSet.has(k)) isHidden = true
            if (matchedMat === null && transformsMap.has(k)) matchedMat = transformsMap.get(k)!
            if (matchedOv === null && materialsMap.has(k)) matchedOv = materialsMap.get(k)!
          }
          const matMode = matchedOv && typeof matchedOv === 'object' ? String(matchedOv.mode ?? '') : ''
          const hideForBbox = (entry.obj as THREE.Mesh).isMesh && matMode === 'bbox'
          entry.obj.visible = !(isHidden || hideForBbox)

          if ((entry.obj as THREE.Mesh).isMesh) {
            const mesh = entry.obj as THREE.Mesh
            if (!this.origMaterials.has(mesh)) this.origMaterials.set(mesh, mesh.material)
            if (!isHidden && (matMode === 'wireframe' || matMode === 'wireframe_bbox')) {
              mesh.material = this.getWireframeMaterial(
                String(matchedOv.color ?? '#58e6d9'),
                typeof matchedOv.opacity === 'number' ? matchedOv.opacity : 1,
              )
              this.overriddenMeshes.add(mesh)
            } else if (!isHidden && matMode === 'emissive') {
              mesh.material = this.getEmissiveMaterial(
                String(matchedOv.color ?? '#ffaa33'),
                typeof matchedOv.intensity === 'number' ? matchedOv.intensity : 3.5,
              )
              this.overriddenMeshes.add(mesh)
            } else {
              const orig = this.origMaterials.get(mesh)
              if (orig) mesh.material = orig
              this.overriddenMeshes.delete(mesh)
            }
          }

          entry.obj.matrixAutoUpdate = false
          if (matchedMat) {
            entry.obj.matrixWorld.copy(sand3dDeltaMatToThree(matchedMat)).multiply(entry.restWorld)
          } else {
            entry.obj.matrixWorld.copy(entry.restWorld)
          }
          entry.obj.matrixWorldNeedsUpdate = false
        }

        for (const cage of fr.bboxCages ?? []) {
          if (cage && cage.bboxMm) {
            this.addBboxCage(cage.bboxMm, cage.color ?? '#58e6d9', cage.opacity ?? 1)
          }
        }

        for (const [name, lEntry] of this.lightsByName) {
          const ov = fr.lights?.[name]
          if (ov) {
            lEntry.light.intensity = lEntry.baseIntensity * ov.intensityScale
            if (ov.colorHex) lEntry.light.color.set(ov.colorHex)
            else lEntry.light.color.copy(lEntry.baseColor)
          } else {
            lEntry.light.intensity = lEntry.baseIntensity
            lEntry.light.color.copy(lEntry.baseColor)
          }
        }

        const eye = sand3dToGltfVec3(fr.camera.eyeMm)
        const tgt = sand3dToGltfVec3(fr.camera.targetMm)
        this.camera.fov = fr.camera.fovDeg
        this.camera.updateProjectionMatrix()
        this.camera.position.set(eye[0], eye[1], eye[2])
        this.camera.lookAt(tgt[0], tgt[1], tgt[2])
        if (this.skyDome) this.skyDome.position.copy(this.camera.position)
        this.renderer.render(this.scene, this.camera)
        if (sheetCtx && sheetCanvas) {
          const r = Math.floor(i / cols)
          const c = i % cols
          const x = c * (tileW + gap)
          const y = r * (tileH + gap)
          sheetCtx.drawImage(this.renderer.domElement, x, y, tileW, tileH)

          if (drawSafeFrame) {
            const g = computeSafeFrameGuide(tileW, tileH)
            const leftX = x + g.cropX
            const rightX = x + g.cropX + g.cropW
            // Subtle darkened outer wings outside the 9:16 vertical Short column
            sheetCtx.fillStyle = 'rgba(10, 12, 16, 0.28)'
            if (g.cropX > 0) sheetCtx.fillRect(x, y, g.cropX, tileH)
            if (g.cropX + g.cropW < tileW) sheetCtx.fillRect(rightX, y, tileW - (g.cropX + g.cropW), tileH)
            // Crisp dashed golden vertical crop lines
            sheetCtx.save()
            sheetCtx.strokeStyle = 'rgba(212, 161, 76, 0.95)'
            sheetCtx.lineWidth = 2
            sheetCtx.setLineDash([6, 4])
            sheetCtx.beginPath()
            sheetCtx.moveTo(leftX, y)
            sheetCtx.lineTo(leftX, y + tileH)
            sheetCtx.moveTo(rightX, y)
            sheetCtx.lineTo(rightX, y + tileH)
            sheetCtx.stroke()
            // Top 10% & bottom 20% Shorts UI safe-zone horizontal ticks
            sheetCtx.strokeStyle = 'rgba(212, 161, 76, 0.55)'
            sheetCtx.lineWidth = 1
            sheetCtx.setLineDash([4, 4])
            sheetCtx.beginPath()
            sheetCtx.moveTo(leftX + 3, y + g.topSafeY)
            sheetCtx.lineTo(rightX - 3, y + g.topSafeY)
            sheetCtx.moveTo(leftX + 3, y + g.bottomSafeY)
            sheetCtx.lineTo(rightX - 3, y + g.bottomSafeY)
            sheetCtx.stroke()
            sheetCtx.restore()
            // Compact 9:16 center badge
            sheetCtx.font = 'bold 11px ui-monospace, monospace'
            const badge = '9:16'
            const bw = sheetCtx.measureText(badge).width
            sheetCtx.fillStyle = 'rgba(20, 23, 28, 0.78)'
            sheetCtx.fillRect(leftX + (g.cropW - bw - 10) * 0.5, y + 6, bw + 10, 17)
            sheetCtx.fillStyle = '#d4a14c'
            sheetCtx.fillText(badge, leftX + (g.cropW - bw) * 0.5, y + 18)
          }

          // Subtle timestamp pill in top-left of each tile
          const label = `t=${fr.tS.toFixed(1)}s`
          sheetCtx.font = 'bold 14px ui-monospace, monospace'
          const tw = sheetCtx.measureText(label).width
          sheetCtx.fillStyle = 'rgba(20, 23, 28, 0.78)'
          sheetCtx.fillRect(x + 8, y + 8, tw + 12, 22)
          sheetCtx.fillStyle = '#e8e2d5'
          sheetCtx.fillText(label, x + 14, y + 24)
        } else {
          out.push(this.renderer.domElement.toDataURL('image/jpeg', 0.84))
        }
      }
      if (sheetCanvas && sheetCtx) {
        out.push(sheetCanvas.toDataURL('image/jpeg', 0.82))
      }
    } finally {
      for (const entry of trackedObjs) {
        entry.obj.visible = entry.prevVisible
        entry.obj.matrixAutoUpdate = entry.prevAutoUpdate
        entry.obj.matrixWorldNeedsUpdate = true
      }
      this.renderer.setPixelRatio(prevPixelRatio)
      this.renderer.setSize(Math.max(1, prevSize.x), Math.max(1, prevSize.y), false)
      this.camera.aspect = prevAspect
      this.camera.fov = prevFov
      this.camera.updateProjectionMatrix()
      this.camera.position.copy(prevPos)
      this.camera.quaternion.copy(prevQuat)
      this.cameraMode = prevMode
      this.currentTimeS = prevTime
      if (this.mixer) this.mixer.setTime(prevTime)
      this.modelRoot.updateMatrixWorld(true)
      this.applyDynamicFrame(prevTime)
      this.playing = prevPlaying
      this.renderer.render(this.scene, this.camera)
    }
    return out
  }

  resetView(): void {
    if (!this.lastBbox || this.lastBbox.isEmpty()) return
    const center = this.lastBbox.getCenter(new THREE.Vector3())
    const size = this.lastBbox.getSize(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z, 100)
    const dist = maxDim * 1.9
    this.camera.near = Math.max(0.5, maxDim * 0.002)
    this.camera.far = Math.max(50_000, maxDim * 30)
    if (this.skyDome) {
      this.skyDome.scale.setScalar(Math.max(20_000, this.camera.far * 0.5))
    }
    this.camera.fov = 45
    this.camera.updateProjectionMatrix()
    this.camera.position.set(center.x + dist * 0.72, center.y + dist * 0.55, center.z + dist * 0.72)
    this.controls.target.copy(center)
    this.controls.minDistance = Math.max(5, maxDim * 0.05)
    this.controls.maxDistance = maxDim * 12
    this.controls.update()
    if (this.cameraMode !== 'free') {
      this.cameraMode = 'free'
      this.callbacks.onCameraModeChange?.('free')
    }
    this.ensureLoop()
  }

  /**
   * Record the active reel at 1x real-time directly from the GPU WebGL canvas (MediaRecorder WebM).
   * Zero server CPU load — a 12s reel records in 12s with the exact live World Skydome & shadows.
   */
  recordReelWebm(opts?: {
    fps?: number
    cameraMode?: CameraMode
    onProgress?: (pct: number) => void
  }): Promise<Blob> {
    if (this.activeRecorder) {
      return Promise.reject(new Error('a live recording is already in progress'))
    }
    const spec = this.spec
    if (!spec) {
      return Promise.reject(new Error('no active reel loaded'))
    }
    const canvas = this.renderer.domElement as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }
    if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      return Promise.reject(new Error('browser MediaRecorder / canvas.captureStream is not available'))
    }

    const fps = Math.max(12, Math.min(60, Math.round(opts?.fps ?? (spec.stepFps && spec.stepFps > 0 ? spec.stepFps : 30))))
    const durationS = Math.max(0.2, spec.durationS)
    const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''

    const prevPlaying = this.playing
    const prevLoop = this.loop
    const prevMode = this.cameraMode
    const prevTime = this.currentTimeS
    const prevSpeed = this.speed

    const targetMode: CameraMode = opts?.cameraMode ?? (spec.shots.some((s) => !s.muted) ? 'director' : this.cameraMode)

    return new Promise<Blob>((resolveBlob, rejectBlob) => {
      const stream = canvas.captureStream(fps)
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 6_000_000,
      })
      const chunks: Blob[] = []
      let cancelled = false
      let finished = false
      let pollId = 0

      const cleanup = () => {
        if (pollId) window.clearInterval(pollId)
        stream.getTracks().forEach((tr) => tr.stop())
        this.activeRecorder = null
        this.loop = prevLoop
        this.speed = prevSpeed
        this.setCameraMode(prevMode)
        this.seek(prevTime)
        this.setPlaying(prevPlaying)
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data)
      }
      recorder.onerror = () => {
        if (finished) return
        finished = true
        cleanup()
        rejectBlob(new Error('WebGL MediaRecorder error'))
      }
      recorder.onstop = () => {
        if (finished) return
        finished = true
        cleanup()
        if (cancelled) {
          rejectBlob(new Error('recording cancelled'))
        } else {
          resolveBlob(new Blob(chunks, { type: mimeType || 'video/webm' }))
        }
      }

      this.activeRecorder = {
        stop: () => {
          if (recorder.state !== 'inactive') recorder.stop()
        },
        cancel: () => {
          cancelled = true
          if (recorder.state !== 'inactive') recorder.stop()
        },
      }

      this.loop = false
      this.speed = 1
      this.setCameraMode(targetMode)
      this.seek(0)
      this.setPlaying(true)
      recorder.start(250)
      opts?.onProgress?.(0)

      pollId = window.setInterval(() => {
        if (finished || this.disposed) {
          if (recorder.state !== 'inactive') recorder.stop()
          return
        }
        const pct = Math.max(0, Math.min(99, Math.round((this.currentTimeS / durationS) * 100)))
        opts?.onProgress?.(pct)
        if (this.currentTimeS >= durationS - 0.02 || !this.playing) {
          opts?.onProgress?.(100)
          if (recorder.state !== 'inactive') recorder.stop()
        }
      }, 100)
    })
  }

  cancelRecording(): void {
    this.activeRecorder?.cancel()
  }

  dispose(): void {
    this.cancelRecording()
    this.disposed = true
    cancelAnimationFrame(this.rafId)
    this.resizeObserver?.disconnect()
    this.controls.removeEventListener('start', this.onControlsStart)
    this.controls.removeEventListener('end', this.onControlsEnd)
    this.controls.removeEventListener('change', this.onControlsChange)
    this.controls.dispose()
    this.renderer.domElement.removeEventListener('wheel', this.onWheel)
    this.renderer.domElement.removeEventListener('keydown', this.onKeyDown)
    this.renderer.domElement.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onWindowBlur)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.clearModel()
    for (const m of this.wireframeMatCache.values()) m.dispose()
    this.wireframeMatCache.clear()
    for (const m of this.cageLineMatCache.values()) m.dispose()
    this.cageLineMatCache.clear()
    this.unitBoxEdges?.dispose()
    this.unitBoxEdges = null
    if (this.skyDome) {
      this.scene.remove(this.skyDome)
      this.skyDome.geometry.dispose()
      ;(this.skyDome.material as THREE.Material).dispose()
      this.skyDome = null
    }
    this.bgTexture?.dispose()
    this.bgTexture = null
    this.envTarget?.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
