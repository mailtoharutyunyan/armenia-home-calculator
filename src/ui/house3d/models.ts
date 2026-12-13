// The houses the 3D tab can show: one glTF per house, with what the viewer
// needs to know about it (storey groups, cut heights, camera shots).
//
// Model frame for every house: metres, Y up, origin at the front-left corner
// of the house, street towards +z; plan (x, y) is model (x, y − plan depth).

import { computeQuantities } from '../../engine/quantities'
import { BRICK_HOUSE_3D, DEFAULT_HOUSE, type HouseParams } from '../../model/house'
import { FEATURES, FLOORS_VIEW, HERO, OVERVIEW, ROOM_VIEWS, type FeatureId, type RoomView, type Shot } from './shots'

export type ModelId = 'zx85' | 'brick'

export interface HouseModel {
  id: ModelId
  file: string
  // The plan the model was built from: the storey outline, the plan card and
  // the storey figures come from it.
  house: HouseParams
  // Floor area in the panel's title, m².
  area: number
  // Root node of the glTF; storey groups hang off it.
  root: string
  // Where the glTF's origin sits in the model frame (build_home.py centres
  // the house on the origin, build_brick.py puts it at the front-left corner).
  offset: [number, number, number]
  plotCenter: [number, number, number]
  // Groups shown only with their storey; the rest is cut by clipping planes.
  floor1: RegExp
  floor2: RegExp
  // Heights of the cuts: under the ground-floor ceiling slab, over the
  // ground-floor roofs, the underside of that slab, under the top ceiling.
  cut: { underSlab1: number; overRoof1: number; slab1Bottom: number; underSlab2: number }
  // Height band of each storey for the highlight, floor slab to ceiling slab.
  band: Record<1 | 2, [number, number]>
  // The real sun over the plot, when the model's orientation is known
  // (directions point at the sun, model frame); else the viewer's presets.
  sun?: Record<'day' | 'golden', [number, number, number]>
  // The glTF has a "Frame" group, the schematic RC frame the frame view shows.
  frame?: boolean
  hero: Shot
  floorsView: Shot
  overview: Shot
  features: { id: FeatureId; shot: Shot }[]
  roomViews: Record<1 | 2, { id: RoomView; shot: Shot }[]>
}

// The brick house of the gallery renders (tools/render/blender/build_brick.py).
export const BRICK_MODEL: HouseModel = {
  id: 'brick',
  file: 'brick-house.glb',
  house: BRICK_HOUSE_3D,
  // as on the project's drawings (the calculator measures 197.5 m² gross)
  area: 193.5,
  root: 'House_Brick',
  offset: [0, 0, 0],
  plotCenter: [8.7, 0, -2.3],
  floor1: /^(Bath|Doors|Ext|Facade|Floors|Furniture|Soft|Walls|Windows)_F1$|^Kitchen$|^Structure$|^Model_F1_/,
  floor2: /_F2$|^Model_F2_/,
  // The ground-floor ceiling slab runs 3.63…3.83, the upper ceiling 6.85…7.05,
  // the low roof over the ground floor tops out at 3.97.
  cut: { underSlab1: 3.55, overRoof1: 3.98, slab1Bottom: 3.628, underSlab2: 6.8 },
  band: { 1: [0.42, 3.86], 2: [3.86, 7.08] },
  hero: HERO,
  floorsView: FLOORS_VIEW,
  overview: OVERVIEW,
  features: FEATURES,
  roomViews: ROOM_VIEWS,
}

// The calculator's default house, 13 × 14 m with the double-height living
// room, on the owner's 25 × 20 m plot (tools/render/blender/home/build_home.py).
// The house spans x 0…14 and z −13…0, the plot x −3…17 and z −16…9: the
// house stands at the back, 3 m from the fences on three sides.
// The summer kitchen is a lean-to in the west side yard (x −2.8…0, z −11.5…−3.4),
// the 6 × 3 m pool in the front garden (x 1.4…7.4, z 3.9…6.9), the carport
// for two cars by the gate (x 10.4…16.7, z 2.2…7.8).
// Levels: floors at 0.45 and 3.45, ceiling slabs 3.23…3.43 and 6.23…6.43.
// Inside views stand at eye height, 1.55 m over the floor.
export const ZX85_MODEL: HouseModel = {
  id: 'zx85',
  file: 'house-13x14.glb',
  house: DEFAULT_HOUSE,
  area: computeQuantities(DEFAULT_HOUSE).geometry.netFloorArea,
  root: 'House_14x13',
  offset: [7, 0, -6.5],
  plotCenter: [7, 0, -3.5],
  // Structure holds both slabs and the roof, so it is cut, not hidden.
  floor1: /_F1$|^Kitchen$|^Model_F1_/,
  floor2: /_F2$|^Model_F2_/,
  cut: { underSlab1: 3.15, overRoof1: 3.5, slab1Bottom: 3.228, underSlab2: 6.15 },
  band: { 1: [0.42, 3.45], 2: [3.45, 6.45] },
  // The street faces NNE (23°): Ararat, at 203° from Nor Nork, is behind the
  // house. Model +z = 23°, +x = 293°. Sun of mid-July over Yerevan (40.2° N):
  // 15:00 solar time (azimuth 258°, 48° up) and 18:20 (289°, 10° up).
  sun: { day: [0.55, 0.74, -0.39], golden: [0.98, 0.18, -0.06] },
  frame: true,
  hero: { pos: [23, 7.6, 16.8], target: [7, 2.6, -6.2] },
  floorsView: { pos: [23.7, 10.5, 13.3], target: [7.4, 2.6, -6.8] },
  overview: { pos: [7, 20, 21], target: [7, 0.5, -3.5] },
  features: [
    // the glazed double-height front of the living room, from the front garden
    { id: 'secondLight', shot: { pos: [9.6, 2.2, 4.2], target: [3.9, 3.5, -0.3], fov: 62 } },
    { id: 'frontTerrace', shot: { pos: [12.0, 2.6, 4.2], target: [3.0, 1.0, 1.0] } },
    { id: 'stair', shot: { pos: [6.7, 2.0, -7.2], target: [6.7, 2.4, -12.0], fov: 62, inside: true } },
    { id: 'summerKitchen', shot: { pos: [-0.4, 1.75, -5.6], target: [-2.3, 1.05, -9.6], fov: 62 } },
    { id: 'swimPool', shot: { pos: [10.0, 3.0, 8.2], target: [4.4, 0.2, 5.4] } },
    { id: 'parking', shot: { pos: [9.0, 2.4, 8.2], target: [14.0, 1.0, 3.6] } },
  ],
  roomViews: {
    1: [
      // from the back of the room up into the double height and out of the glazing
      { id: 'livingDining', shot: { pos: [7.2, 2.0, -6.4], target: [1.5, 3.2, -0.3], fov: 62, inside: true } },
      { id: 'kitchen', shot: { pos: [6.8, 2.0, -8.1], target: [0.5, 1.5, -9.0], fov: 62, inside: true } },
      { id: 'bedroom', shot: { pos: [13.3, 1.8, -5.1], target: [10.8, 1.1, -0.9], fov: 62, inside: true } },
    ],
    2: [
      { id: 'master', shot: { pos: [4.9, 5.0, -10.0], target: [2.0, 4.4, -7.3], fov: 62, inside: true } },
      // the gallery looks over the double height into the living room
      { id: 'gallery', shot: { pos: [9.0, 5.0, -1.0], target: [2.0, 2.6, -6.0], fov: 62, inside: true } },
      { id: 'bedroom3', shot: { pos: [10.4, 5.0, -4.0], target: [13.2, 4.4, -0.8], fov: 62, inside: true } },
    ],
  },
}

// The model to show for a project: the brick projects get the brick house,
// everything else the 13 × 14 house the calculator opens with.
export function modelFor(house: HouseParams): HouseModel {
  return house.planLayout === 'brick193' || house.planLayout === 'brickFull' ? BRICK_MODEL : ZX85_MODEL
}

// Whether the model is the project itself, or only a stand-in for it.
export function modelIsProject(model: HouseModel, house: HouseParams): boolean {
  const m = model.house
  return (
    house.planLayout === m.planLayout &&
    house.length === m.length &&
    house.width === m.width &&
    house.floors === m.floors &&
    (house.hallArea ?? 0) === (m.hallArea ?? 0)
  )
}
