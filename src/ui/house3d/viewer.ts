// three.js scene of a house of the 3D tab (models.ts says which).
//
// Kept apart from the React panel: the panel owns the buttons, this class owns
// WebGL. It renders on demand (only while something moves), because the scene
// is static and a viewer left open in a background tab should not burn a
// laptop battery.

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { buildFloorPlan } from '../../engine/floorplan'
import { HAS_DIFFUSE, SURFACES, TEX_SIZE, type TexSet } from './surfaces'
import type { HouseModel } from './models'
import type { Shot } from './shots'

export type LightMode = 'day' | 'golden'
export type FloorMode = '1' | '2' | 'all'

const BASE = `${import.meta.env.BASE_URL}models/`

// Model frame: metres, Y up, origin at the front-left corner of the house,
// the street towards +z (models.ts has each house's numbers).

// Sun and sky for the two lighting presets. Directions point at the sun.
const LIGHTS: Record<
  LightMode,
  {
    dir: [number, number, number]
    color: number
    sun: number
    env: number
    exposure: number
    lamps: number
    // Candela of the room lamps lit around the eye in an inside view.
    rooms: number
    sky: [string, string, string]
  }
> = {
  // High summer sun from the front right: the facade in light, crisp shadows.
  day: {
    dir: [0.42, 0.78, 0.47],
    color: 0xfff1de,
    sun: 4.2,
    env: 0.55,
    exposure: 1.0,
    lamps: 0.15,
    rooms: 4,
    sky: ['#3f74b4', '#8fb2d6', '#dfe5e6'],
  },
  // Low sun raking the facade from the left; the soffit downlights come on.
  golden: {
    dir: [-0.74, 0.22, 0.63],
    color: 0xffae62,
    sun: 3.4,
    env: 0.45,
    exposure: 0.95,
    lamps: 1,
    rooms: 8,
    sky: ['#3d5283', '#c09a98', '#f6c58e'],
  },
}

// Azimuth of the glow in qwantani_dusk_2 (column 604 of 1024): the sky is
// turned so that its bright patch sits where the sun light comes from.
const HDRI_SUN_AZIMUTH = (604 / 1024 - 0.5) * Math.PI * 2

const NO_CUT = 1000

// The structural frame of the 13 × 14 house: a group of its own in the glTF,
// hidden until the frame view asks for it. In that view only the parts that
// carry loads (slabs, stair) and the ground they stand on stay with it.
const FRAME = /^Frame/
const FRAME_KEEP = /^(Structure|Stair|Site)$/

// Room lamps lit around the eye inside: a few nearest ones light a room and
// its doorway; all forty would cost a shader loop each on every pixel.
const ROOM_LAMPS = 4
// About 2700 K, a warm LED bulb.
const ROOM_LAMP_COLOR = 0xffc999

const DEFAULT_FOV = 45
const FLY_MS = 1400

export interface ViewerCallbacks {
  onProgress: (fraction: number) => void
}

export class HouseViewer {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(45, 1, 0.1, 900)
  private controls: OrbitControls
  private sun = new THREE.DirectionalLight()
  private model: THREE.Object3D | null = null
  private groups: THREE.Object3D[] = []
  private pmrem: THREE.PMREMGenerator
  private envTarget: THREE.WebGLRenderTarget | null = null
  private lamps: THREE.MeshStandardMaterial[] = []
  private lampBase = 1
  // Shared by every material: moving the constant moves the cut everywhere.
  private cutAbove = new THREE.Plane(new THREE.Vector3(0, -1, 0), NO_CUT)
  private cutBelow = new THREE.Plane(new THREE.Vector3(0, 1, 0), NO_CUT)
  private floors: FloorMode = 'all'
  private roof = true
  private dirty = true
  private tween: {
    from: THREE.Vector3
    to: THREE.Vector3
    fromT: THREE.Vector3
    toT: THREE.Vector3
    fromFov: number
    toFov: number
    t0: number
  } | null = null
  private inside = false
  private storeyMarks: Record<1 | 2, THREE.Group>
  private shift = { x: 0, y: 0 }
  private baseFov = DEFAULT_FOV
  private lineMats: LineMaterial[] = []
  // Post effects (ambient occlusion, lamp glow); null on phones.
  private composer: EffectComposer | null = null
  private marked = false
  // Where the Blender scene had its room lamps, and the few lights that stand
  // in for them while the camera is inside.
  private lampSpots: THREE.Vector3[] = []
  private roomLights: THREE.PointLight[] = []
  private frameOn = false
  private frameParts: THREE.Object3D[] = []
  private resizeObs: ResizeObserver
  private disposed = false

  constructor(
    private host: HTMLElement,
    private reducedMotion: boolean,
    onInteract: () => void,
    private m: HouseModel,
  ) {
    // Throws when WebGL is unavailable; the panel shows a note in that case.
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.shadowMap.enabled = true
    // PCFSoftShadowMap is gone since r180; PCF with a radius is the soft one now.
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    // The sun does not move between presses, so the shadow map is redrawn
    // only when the light or the cut changes.
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.localClippingEnabled = true
    this.renderer.domElement.style.display = 'block'
    host.appendChild(this.renderer.domElement)
    // A few full-screen passes a frame: fine for a desktop GPU, too slow for
    // a phone, which keeps the plain render.
    if (!window.matchMedia('(pointer: coarse)').matches) this.composer = this.makeComposer()

    this.pmrem = new THREE.PMREMGenerator(this.renderer)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 2
    this.controls.maxDistance = 85
    // Never below the horizon: the model has no underside worth seeing.
    this.controls.maxPolarAngle = Math.PI * 0.49
    // Pan slides along the ground instead of lifting the camera off it.
    this.controls.screenSpacePanning = false
    this.controls.autoRotateSpeed = 0.3
    // The idle spin is a hint that the model can be turned; any touch ends it.
    this.controls.addEventListener('start', () => {
      this.controls.autoRotate = false
      this.tween = null
      onInteract()
    })
    this.controls.addEventListener('change', () => (this.dirty = true))

    this.sun.castShadow = true
    this.sun.shadow.mapSize.setScalar(window.matchMedia('(pointer: coarse)').matches ? 2048 : 4096)
    this.sun.shadow.radius = 3
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.03
    const sc = this.sun.shadow.camera
    sc.left = sc.bottom = -19
    sc.right = sc.top = 19
    sc.near = 1
    sc.far = 140
    this.sun.target.position.set(...m.plotCenter)
    this.scene.add(this.sun, this.sun.target)

    // The storey outline follows the calculator's plan of the house, so the
    // frame bends round the recessed front and the stair block like the walls do.
    this.storeyMarks = { 1: this.storeyMark(1), 2: this.storeyMark(2) }
    this.scene.add(this.storeyMarks[1], this.storeyMarks[2])

    this.flyTo(m.hero, false)

    this.resizeObs = new ResizeObserver(() => this.resize())
    this.resizeObs.observe(host)
    this.resize()
    this.renderer.setAnimationLoop(() => this.frame())
  }

  async load({ onProgress }: ViewerCallbacks) {
    // Progress is weighted by size: a model is ~6 MB, the sky and the
    // textures together about the same, loaded in parallel.
    let modelPart = 0
    let restPart = 0
    const report = () => onProgress(0.5 * modelPart + 0.5 * restPart)
    const manager = new THREE.LoadingManager()
    manager.onProgress = (_url, loaded, total) => {
      restPart = loaded / total
      report()
    }

    const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    const modelP = gltfLoader.loadAsync(`${BASE}${this.m.file}`, (e) => {
      if (e.lengthComputable) {
        modelPart = e.loaded / e.total
        report()
      }
    })
    // Float data, so the sky can be adjusted in place before it is prefiltered.
    const skyP = new HDRLoader(manager).setDataType(THREE.FloatType).loadAsync(`${BASE}sky.hdr`)
    const texP = this.loadTextures(manager)

    const [gltf, sky, tex] = await Promise.all([modelP, skyP, texP])
    if (this.disposed) {
      sky.dispose()
      Object.values(tex).forEach((t) => t.dispose())
      disposeTree(gltf.scene)
      return
    }

    sky.mapping = THREE.EquirectangularReflectionMapping
    neutralise(sky)
    this.envTarget = this.pmrem.fromEquirectangular(sky)
    this.scene.environment = this.envTarget.texture
    // The dusk HDRI lights the scene and shows in reflections, but as a
    // backdrop it would make every view an evening one; the visible sky is a
    // plain gradient per lighting preset instead.
    sky.dispose()

    this.model = gltf.scene
    this.model.position.set(...this.m.offset)
    // Point lights of the Blender scene (room lamps for Twinmotion) would cost
    // a shader pass each; the sun, the sky and the emissive lamps light it
    // outside. Their places are kept for the few lamps lit in an inside view.
    const lights: THREE.Object3D[] = []
    this.model.traverse((o) => {
      if (o instanceof THREE.Light) lights.push(o)
    })
    this.model.updateMatrixWorld(true)
    // Only the lamps inside the house: the carport and terrace ones would
    // light a room through its walls.
    const { L, W } = buildFloorPlan(this.m.house, 0)
    this.lampSpots = lights
      .filter((l) => l instanceof THREE.PointLight)
      .map((l) => l.getWorldPosition(new THREE.Vector3()))
      .filter((p) => p.x > 0 && p.x < L && p.z > -W && p.z < 0)
    lights.forEach((l) => l.removeFromParent())
    for (let i = 0; i < Math.min(ROOM_LAMPS, this.lampSpots.length); i++) {
      const lamp = new THREE.PointLight(ROOM_LAMP_COLOR, 0, 6, 2)
      lamp.visible = false
      this.roomLights.push(lamp)
      this.scene.add(lamp)
    }
    // Storey groups hang off the model's root; loose furniture models sit
    // one level deeper, in Furniture_Models.
    const house = this.model.getObjectByName(this.m.root) ?? this.model
    this.groups = [...house.children, ...(house.getObjectByName('Furniture_Models')?.children ?? [])]
    // The frame's top objects, wherever the exporter hung them.
    this.model.traverse((o) => {
      if (FRAME.test(o.name) && !FRAME.test(o.parent?.name ?? '')) this.frameParts.push(o)
    })
    this.dressModel(this.model, tex)
    this.scene.add(this.model)
    this.addGround(tex)

    this.setLight('golden')
    this.applyCut()
    // The room lamps change the light count every shader is built for; built
    // now, behind the loading screen, the first step into a room does not
    // stall on recompiling the whole house.
    if (this.roomLights.length) {
      this.roomLights.forEach((lamp) => (lamp.visible = true))
      await this.renderer.compileAsync(this.scene, this.camera)
      this.roomLights.forEach((lamp) => (lamp.visible = false))
    }
  }

  // ── Public controls ────────────────────────────────────────────────────

  setLight(mode: LightMode) {
    const l = LIGHTS[mode]
    const dir = new THREE.Vector3(...(this.m.sun?.[mode] ?? l.dir)).normalize()
    this.sun.position.set(...this.m.plotCenter).addScaledVector(dir, 70)
    this.sun.color.setHex(l.color)
    this.sun.intensity = l.sun
    this.renderer.toneMappingExposure = l.exposure
    this.scene.environmentIntensity = l.env
    this.scene.environmentRotation.y = HDRI_SUN_AZIMUTH - Math.atan2(dir.z, dir.x)
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose()
    this.scene.background = skyGradient(l.sky, l.exposure)
    for (const m of this.lamps) m.emissiveIntensity = this.lampBase * l.lamps
    for (const lamp of this.roomLights) lamp.intensity = l.rooms
    this.renderer.shadowMap.needsUpdate = true
    this.dirty = true
  }

  setFloors(mode: FloorMode) {
    this.floors = mode
    this.applyCut()
  }

  setRoof(on: boolean) {
    this.roof = on
    this.applyCut()
  }

  // The reinforced-concrete frame on its own: walls, windows and furniture go,
  // the slabs, the stair and the site stay. The cut and the roof switch still
  // apply on top of it.
  setFrame(on: boolean) {
    this.frameOn = on
    this.applyCut()
  }

  // Moves the camera to a shot: an eased flight outside, a cut when the move
  // goes through a wall (into a room or out of one), and always a cut when the
  // visitor asked for reduced motion.
  flyTo(shot: Shot, animate = !this.reducedMotion) {
    const to = new THREE.Vector3(...shot.pos)
    let toT = new THREE.Vector3(...shot.target)
    const inside = !!shot.inside
    if (inside) {
      // Turning on the spot: the orbit centre is half a metre ahead of the eye.
      toT = to.clone().add(toT.sub(to).setLength(0.5))
    }
    const cut = !animate || inside || this.inside
    this.setInside(inside)
    this.controls.autoRotate = false
    const toFov = shot.fov ?? DEFAULT_FOV
    if (cut) {
      this.tween = null
      this.camera.position.copy(to)
      this.controls.target.copy(toT)
      this.baseFov = toFov
      this.camera.fov = this.fitFov(toFov)
      this.camera.updateProjectionMatrix()
      this.controls.update()
      if (inside) this.lightRoom()
    } else {
      this.tween = {
        from: this.camera.position.clone(),
        to,
        fromT: this.controls.target.clone(),
        toT,
        fromFov: this.baseFov,
        toFov,
        t0: performance.now(),
      }
    }
    this.dirty = true
  }

  // Slow turn around the house on the opening screen.
  setAutoRotate(on: boolean) {
    this.controls.autoRotate = on && !this.reducedMotion && !this.inside
    this.dirty = true
  }

  // Outline and a faint glow on one storey (0 clears it).
  highlightStorey(n: 0 | 1 | 2) {
    this.storeyMarks[1].visible = n === 1
    this.storeyMarks[2].visible = n === 2
    this.marked = n !== 0
    this.dirty = true
  }

  // Shifts the picture off centre, so the house is not hidden behind the side
  // panel on a wide screen or behind the bottom sheet on a phone. Fractions
  // of the canvas size; positive x moves the house right, positive y up.
  setFrameShift(x: number, y: number) {
    this.shift = { x, y }
    this.applyShift()
  }

  reset() {
    this.setFloors('all')
    this.setRoof(true)
    this.flyTo(this.m.hero)
  }

  dispose() {
    this.disposed = true
    this.renderer.setAnimationLoop(null)
    this.resizeObs.disconnect()
    this.controls.dispose()
    if (this.composer) {
      for (const p of this.composer.passes) p.dispose()
      this.composer.dispose()
    }
    disposeTree(this.scene)
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose()
    this.envTarget?.dispose()
    this.pmrem.dispose()
    this.renderer.dispose()
    // Browsers cap live WebGL contexts (~16); switching tabs back and forth
    // must not leak one each time.
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private frame() {
    if (this.tween) {
      const k = Math.min(1, (performance.now() - this.tween.t0) / FLY_MS)
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2
      this.camera.position.lerpVectors(this.tween.from, this.tween.to, e)
      this.controls.target.lerpVectors(this.tween.fromT, this.tween.toT, e)
      this.baseFov = THREE.MathUtils.lerp(this.tween.fromFov, this.tween.toFov, e)
      this.camera.fov = this.fitFov(this.baseFov)
      this.camera.updateProjectionMatrix()
      if (k === 1) this.tween = null
      this.dirty = true
    }
    // Keep the orbit centre over the plot and at most roof height, so a long
    // pan cannot lose the house off into the empty field.
    if (!this.inside) {
      const t = this.controls.target
      t.x = THREE.MathUtils.clamp(t.x, -12, 30)
      t.z = THREE.MathUtils.clamp(t.z, -22, 18)
      t.y = THREE.MathUtils.clamp(t.y, 0.3, 8)
    }
    if (this.controls.update()) this.dirty = true
    if (!this.dirty) return
    this.dirty = false
    // With a storey marked the picture skips the effects: the AO's normal
    // pass would take the band's glow and wide lines for walls and shade the
    // facade behind them, and OutputPass would tone-map the white of lines
    // that are meant to stay white.
    if (this.composer && !this.marked) this.composer.render()
    else this.renderer.render(this.scene, this.camera)
  }

  // The scene is drawn into a half-float target, so lamps keep their
  // brightness above 1 for the bloom; tone mapping and sRGB are applied once,
  // by OutputPass (the renderer skips them when drawing into a target). The
  // canvas' own antialiasing does not reach a target, hence MSAA on it.
  private makeComposer() {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 })
    const composer = new EffectComposer(this.renderer, target)
    composer.addPass(new RenderPass(this.scene, this.camera))
    // Contact shadows in corners, under eaves and furniture. The radius is in
    // metres: wide enough for a skirting or a window reveal, short of
    // darkening whole rooms.
    const gtao = new GTAOPass(this.scene, this.camera, 1, 1)
    gtao.blendIntensity = 0.9
    gtao.updateGtaoMaterial({ radius: 0.4 })
    // Its normal pass draws every mesh with this one material: given the
    // section planes, cut-away parts do not shade the cut; double-sided like
    // the model's own materials, so walls seen from behind still count.
    gtao.normalMaterial.clippingPlanes = [this.cutAbove, this.cutBelow]
    gtao.normalMaterial.side = THREE.DoubleSide
    composer.addPass(gtao)
    // Only what is far above a sunlit wall glows: lamps, the sun on glass.
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.25, 0.4, 3))
    composer.addPass(new OutputPass())
    return composer
  }

  // Lights the lamps of the eye's storey nearest to it.
  private lightRoom() {
    const eye = this.camera.position
    const [lo, hi] = this.m.band[eye.y < this.m.band[2][0] ? 1 : 2]
    const near = this.lampSpots
      .filter((p) => p.y > lo && p.y < hi)
      .sort((a, b) => a.distanceToSquared(eye) - b.distanceToSquared(eye))
    this.roomLights.forEach((lamp, i) => {
      lamp.visible = i < near.length
      if (lamp.visible) lamp.position.copy(near[i])
    })
    this.dirty = true
  }

  private resize() {
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    if (!w || !h) return
    this.renderer.setSize(w, h, false)
    this.composer?.setSize(w, h)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.camera.aspect = w / h
    this.camera.fov = this.fitFov(this.baseFov)
    for (const m of this.lineMats) m.resolution.set(w, h)
    this.applyShift()
  }

  // The shots are framed for a landscape window. On a portrait phone the same
  // vertical angle would crop the house to its middle, so the lens widens to
  // keep the horizontal angle, up to a limit past which it starts to distort.
  private fitFov(base: number) {
    const a = this.camera.aspect
    if (a >= 1) return base
    const half = THREE.MathUtils.degToRad(base / 2)
    return Math.min(80, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / a)))
  }

  private applyShift() {
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    const { x, y } = this.shift
    if (w && h && (x || y)) this.camera.setViewOffset(w, h, -x * w, y * h, w, h)
    else this.camera.clearViewOffset()
    this.camera.updateProjectionMatrix()
    this.dirty = true
  }

  // Inside a room the drag looks around (inverted, like turning the head),
  // zoom and pan are off: the eye stays where the plan point put it.
  private setInside(on: boolean) {
    this.inside = on
    const c = this.controls
    c.enableZoom = !on
    c.enablePan = !on
    c.rotateSpeed = on ? -0.35 : 1
    c.minDistance = on ? 0.1 : 2
    c.maxPolarAngle = on ? Math.PI * 0.85 : Math.PI * 0.49
    c.minPolarAngle = on ? Math.PI * 0.15 : 0
    if (on) {
      c.autoRotate = false
      this.highlightStorey(0)
    } else {
      for (const lamp of this.roomLights) lamp.visible = false
    }
  }

  private applyCut() {
    if (!this.model) return
    const f = this.floors
    let above = NO_CUT
    let below = NO_CUT
    const cut = this.m.cut
    if (f === '1') above = this.roof ? cut.overRoof1 : cut.underSlab1
    else if (!this.roof) above = cut.underSlab2
    // The upper floor alone stands on its slab, the ground floor is cut away.
    if (f === '2') below = -cut.slab1Bottom
    this.cutAbove.constant = above
    this.cutBelow.constant = below

    for (const o of this.groups) {
      const n = o.name
      if (FRAME.test(n)) continue
      let show = true
      if (this.m.floor1.test(n)) show = f !== '2'
      else if (this.m.floor2.test(n)) show = f !== '1'
      else if (n === 'Roof_F1') show = this.roof && f !== '2'
      else if (n === 'Roof_F2') show = this.roof && f !== '1'
      // Sheer curtains run both storeys in one mesh; over a closed ground
      // floor their upper hems would poke through the roof deck.
      else if (n === 'Curtains') show = !(f === '1' && this.roof)
      if (this.frameOn && !FRAME_KEEP.test(n)) show = false
      o.visible = show
    }
    for (const o of this.frameParts) o.visible = this.frameOn
    this.renderer.shadowMap.needsUpdate = true
    this.dirty = true
  }

  // A light curtain round the storey's walls with a crisp line along its top,
  // bottom and corners, after the apartment highlight of estate-agent tours.
  private storeyMark(n: 1 | 2) {
    const plan = buildFloorPlan(this.m.house, n - 1)
    const [y0, y1] = this.m.band[n]
    const edges = outlineEdges(plan.outline ?? [{ x: 0, y: 0, w: plan.L, h: plan.W }], plan.W, 0.12)

    const quad: number[] = []
    const lines: number[] = []
    const corners = new Map<string, { h: boolean; v: boolean; x: number; z: number }>()
    for (const [ax, az, bx, bz] of edges) {
      quad.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az)
      lines.push(ax, y0, az, bx, y0, bz, ax, y1, az, bx, y1, bz)
      for (const [x, z] of [[ax, az], [bx, bz]]) {
        const k = `${x.toFixed(3)}:${z.toFixed(3)}`
        const c = corners.get(k) ?? { h: false, v: false, x, z }
        if (az === bz) c.h = true
        else c.v = true
        corners.set(k, c)
      }
    }
    // Uprights only where the outline turns, not where it was split into cells.
    for (const c of corners.values()) if (c.h && c.v) lines.push(c.x, y0, c.z, c.x, y1, c.z)

    const glowGeo = new THREE.BufferGeometry()
    glowGeo.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3))
    // Additive: the band brightens the facade under it instead of covering it.
    const glow = new THREE.Mesh(
      glowGeo,
      new THREE.MeshBasicMaterial({
        color: 0xfff6e8,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    )
    // The storey's edges run under the roof overhangs and behind the house,
    // so the frame is drawn twice: solid where it is in view, faint where the
    // building hides it. It then reads as one whole storey from any side.
    const geo = new LineSegmentsGeometry().setPositions(lines)
    const seen = new LineMaterial({ color: 0xffffff, linewidth: 2.5, transparent: true, opacity: 0.95, toneMapped: false })
    const hidden = new LineMaterial({
      color: 0xffffff,
      linewidth: 1.5,
      transparent: true,
      opacity: 0.4,
      depthTest: false,
      toneMapped: false,
    })
    this.lineMats.push(seen, hidden)
    const behind = new LineSegments2(geo, hidden)
    behind.renderOrder = 1
    const front = new LineSegments2(geo, seen)
    front.renderOrder = 2
    const g = new THREE.Group()
    g.add(glow, behind, front)
    g.visible = false
    return g
  }

  private async loadTextures(manager: THREE.LoadingManager) {
    const loader = new THREE.TextureLoader(manager)
    const out: Record<string, THREE.Texture> = {}
    const jobs: Promise<void>[] = []
    for (const set of Object.keys(TEX_SIZE) as TexSet[]) {
      const kinds = HAS_DIFFUSE[set] ? ['diff', 'nor', 'rough'] : ['nor', 'rough']
      for (const kind of kinds) {
        jobs.push(
          loader.loadAsync(`${BASE}tex/${set}_${kind}.webp`).then((t) => {
            t.wrapS = t.wrapT = THREE.RepeatWrapping
            if (kind === 'diff') t.colorSpace = THREE.SRGBColorSpace
            t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
            out[`${set}_${kind}`] = t
          }),
        )
      }
    }
    await Promise.all(jobs)
    return out
  }

  private dressModel(root: THREE.Object3D, tex: Record<string, THREE.Texture>) {
    const replaced = new Map<THREE.Material, THREE.Material>()
    const clip = [this.cutAbove, this.cutBelow]

    const make = (old: THREE.Material): THREE.Material => {
      const name = old.name
      const s = SURFACES[name]
      let m: THREE.Material
      if (name === 'Glass' || name === 'Water') {
        // Real transmission would render the scene twice; for window panes a
        // thin tinted sheet that reflects the sky reads the same and stays cheap.
        const water = name === 'Water'
        m = new THREE.MeshPhysicalMaterial({
          name,
          color: water ? 0x1d6f7a : 0x9fb4bd,
          roughness: water ? 0.08 : 0.03,
          metalness: 0,
          transparent: true,
          opacity: water ? 0.82 : 0.32,
          envMapIntensity: water ? 1.2 : 1.8,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      } else if (s) {
        const std = new THREE.MeshStandardMaterial({
          name,
          color: s.color,
          roughness: s.roughness,
          metalness: s.metalness ?? 0,
          side: THREE.DoubleSide,
        })
        if (s.set) {
          const repeat = 1 / (s.size ?? TEX_SIZE[s.set])
          // A clone shares the image (one GPU upload) but has its own repeat.
          const pick = (kind: string) => {
            const base = tex[`${s.set}_${kind}`]
            if (!base) return null
            const t = base.clone()
            t.repeat.set(repeat, repeat)
            return t
          }
          std.map = pick('diff')
          std.normalMap = pick('nor')
          std.roughnessMap = pick('rough')
          const ns = s.normal ?? 1
          std.normalScale.set(ns, ns)
        }
        m = std
        old.dispose()
      } else {
        m = old
      }
      m.clippingPlanes = clip
      m.clipShadows = true
      if (name === 'Light_Emissive' && m instanceof THREE.MeshStandardMaterial) {
        this.lamps.push(m)
        this.lampBase = m.emissiveIntensity
      }
      return m
    }

    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      const next = mats.map((old: THREE.Material) => {
        let m = replaced.get(old)
        if (!m) {
          m = make(old)
          replaced.set(old, m)
        }
        return m
      })
      o.material = Array.isArray(o.material) ? next : next[0]
      const name = next[0].name
      // Light sheets and see-through surfaces should not darken what is behind.
      const clear = name === 'Glass' || name === 'Water' || name === 'Light_Emissive' || name === 'Curtain_Sheer'
      o.castShadow = !clear
      o.receiveShadow = true
    })
  }

  // Field around the plot, so the house does not stand in a void. It fades
  // out into the sky towards the edge instead of ending at a visible rim.
  private addGround(tex: Record<string, THREE.Texture>) {
    const map = tex.grass_diff.clone()
    map.repeat.setScalar(1 / 6)
    const R = 320
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(R, 96),
      new THREE.MeshStandardMaterial({
        color: 0x9c9a7e,
        map,
        roughness: 1,
        alphaMap: radialFade(),
        transparent: true,
      }),
    )
    // CircleGeometry's UVs run 0…1 across the disc; the grass needs metres,
    // the fade needs the 0…1. The fade reads the second UV set.
    const uv = ground.geometry.attributes.uv
    ground.geometry.setAttribute('uv1', uv.clone())
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) - 0.5) * 2 * R, (uv.getY(i) - 0.5) * 2 * R)
    ;(ground.material.alphaMap as THREE.Texture).channel = 1
    ground.rotation.x = -Math.PI / 2
    // Just under the lawn (its top is at 0, bottom at −0.03): no z-fighting.
    ground.position.set(this.m.plotCenter[0], -0.05, this.m.plotCenter[2])
    ground.receiveShadow = true
    // Drawn before glass and water, which are transparent too.
    ground.renderOrder = -1
    this.scene.add(ground)
  }
}

// Vertical gradient laid out as an equirectangular image: zenith at the top,
// horizon in the middle, the lower half (hidden by the ground) the horizon colour.
// The colours are the ones meant to be seen on screen. The renderer would
// leave an sRGB backdrop out of tone mapping, but OutputPass tone-maps the
// whole picture, sky included, and greys it; so the gradient is stored
// as the light that ACES at this exposure turns back into those colours.
// Being linear, it is tone-mapped on the plain render path as well, so both
// paths show the same sky.
function skyGradient([zenith, mid, horizon]: [string, string, string], exposure: number) {
  const c = document.createElement('canvas')
  c.width = 4
  c.height = 256
  const g = c.getContext('2d')!
  const grad = g.createLinearGradient(0, 0, 0, 128)
  grad.addColorStop(0, zenith)
  // The camera rarely looks more than 25° up, so most of the colour change
  // happens in the band just above the horizon.
  grad.addColorStop(0.72, mid)
  grad.addColorStop(1, horizon)
  g.fillStyle = grad
  g.fillRect(0, 0, 4, 128)
  g.fillStyle = horizon
  g.fillRect(0, 128, 4, 128)
  const px = g.getImageData(0, 0, 4, 256).data
  const data = new Uint16Array(px.length)
  const col = new THREE.Color()
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 4; x++) {
      const i = (y * 4 + x) * 4
      untoneMap(col.setRGB(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, THREE.SRGBColorSpace), exposure)
      // Texture rows run bottom-up, canvas rows top-down.
      const o = ((255 - y) * 4 + x) * 4
      data[o] = THREE.DataUtils.toHalfFloat(col.r)
      data[o + 1] = THREE.DataUtils.toHalfFloat(col.g)
      data[o + 2] = THREE.DataUtils.toHalfFloat(col.b)
      data[o + 3] = THREE.DataUtils.toHalfFloat(1)
    }
  }
  const t = new THREE.DataTexture(data, 4, 256, THREE.RGBAFormat, THREE.HalfFloatType)
  t.mapping = THREE.EquirectangularReflectionMapping
  t.colorSpace = THREE.LinearSRGBColorSpace
  t.magFilter = t.minFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

// three's ACES fit (tonemapping_pars_fragment.glsl.js) run backwards: the
// linear colour that ACESFilmicToneMapping at this exposure maps onto c.
const ACES_IN_INV = new THREE.Matrix3()
  .set(0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777)
  .invert()
const ACES_OUT_INV = new THREE.Matrix3()
  .set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602)
  .invert()

function untoneMap(c: THREE.Color, exposure: number) {
  // RRTAndODTFit is a ratio of quadratics; for an output y its input is the
  // positive root of (1 − 0.983729y)v² + (0.0245786 − 0.432951y)v − (0.000090537 + 0.238081y).
  const fit = (y: number) => {
    y = THREE.MathUtils.clamp(y, 0, 1)
    const a = 1 - 0.983729 * y
    const b = 0.0245786 - 0.432951 * y
    const k = -(0.000090537 + 0.238081 * y)
    return (-b + Math.sqrt(b * b - 4 * a * k)) / (2 * a)
  }
  const v = new THREE.Vector3(c.r, c.g, c.b).applyMatrix3(ACES_OUT_INV)
  v.set(fit(v.x), fit(v.y), fit(v.z)).applyMatrix3(ACES_IN_INV).multiplyScalar(0.6 / exposure)
  return c.setRGB(Math.max(0, v.x), Math.max(0, v.y), Math.max(0, v.z))
}

// qwantani_dusk_2 is a lilac dusk: as it is, it turns travertine pink and
// glass mauve. Most of its colour is taken out, the light and its direction
// stay; a slight blue is kept so shade still reads as sky-lit.
function neutralise(tex: THREE.DataTexture) {
  const d = tex.image.data as Float32Array
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
    d[i] = (lum + (d[i] - lum) * 0.2) * 0.95
    d[i + 1] = lum + (d[i + 1] - lum) * 0.2
    d[i + 2] = (lum + (d[i + 2] - lum) * 0.2) * 1.08
  }
  tex.needsUpdate = true
}

// Opaque in the middle (the plot and some 60 m around), clear at the rim.
function radialFade() {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128)
  grad.addColorStop(0, '#fff')
  grad.addColorStop(0.25, '#fff')
  grad.addColorStop(0.95, '#000')
  g.fillStyle = grad
  g.fillRect(0, 0, 256, 256)
  return new THREE.CanvasTexture(c)
}

// Outer edges of a union of plan rectangles (grown by a margin), in model x/z.
// The rectangles overlap, so the union is cut into grid cells and a cell side
// is an outer edge when the neighbouring cell is empty.
// Plan y runs from the back wall (0) to the facade (depth), model z from −depth to 0.
function outlineEdges(rects: { x: number; y: number; w: number; h: number }[], depth: number, margin: number) {
  const rs = rects.map((r) => ({
    x0: r.x - margin,
    x1: r.x + r.w + margin,
    z0: r.y - depth - margin,
    z1: r.y + r.h - depth + margin,
  }))
  const uniq = (v: number[]) => [...new Set(v.map((n) => Math.round(n * 1000) / 1000))].sort((a, b) => a - b)
  const xs = uniq(rs.flatMap((r) => [r.x0, r.x1]))
  const zs = uniq(rs.flatMap((r) => [r.z0, r.z1]))
  const filled = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= xs.length - 1 || j >= zs.length - 1) return false
    const cx = (xs[i] + xs[i + 1]) / 2
    const cz = (zs[j] + zs[j + 1]) / 2
    return rs.some((r) => cx > r.x0 && cx < r.x1 && cz > r.z0 && cz < r.z1)
  }
  const out: [number, number, number, number][] = []
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < zs.length - 1; j++) {
      if (!filled(i, j)) continue
      if (!filled(i - 1, j)) out.push([xs[i], zs[j], xs[i], zs[j + 1]])
      if (!filled(i + 1, j)) out.push([xs[i + 1], zs[j], xs[i + 1], zs[j + 1]])
      if (!filled(i, j - 1)) out.push([xs[i], zs[j], xs[i + 1], zs[j]])
      if (!filled(i, j + 1)) out.push([xs[i], zs[j + 1], xs[i + 1], zs[j + 1]])
    }
  }
  return out
}

function disposeTree(root: THREE.Object3D) {
  const textures = new Set<THREE.Texture>()
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    o.geometry.dispose()
    const mats: THREE.Material[] = Array.isArray(o.material) ? o.material : [o.material]
    for (const m of mats) {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) textures.add(v)
      m.dispose()
    }
  })
  textures.forEach((t) => t.dispose())
}
