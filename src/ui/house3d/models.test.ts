import { describe, expect, it } from 'vitest'
import { buildFloorPlan } from '../../engine/floorplan'
import { computeQuantities } from '../../engine/quantities'
import { applyProject, DEFAULT_HOUSE } from '../../model/house'
import { BRICK_MODEL, modelFor, modelIsProject, ZX85_MODEL, type HouseModel } from './models'

// Plan (x, y) of a model point, and the room of the storey it stands in.
function roomAt(model: HouseModel, storey: 1 | 2, [x, , z]: [number, number, number]) {
  const plan = buildFloorPlan(model.house, storey - 1, undefined, { lang: 'en' })
  const y = z + plan.W
  return plan.rooms.find((r) => !r.open && x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h)?.label
}

describe('3D models', () => {
  it('the calculator opens on the 13 × 14 model, and it is the project itself', () => {
    expect(modelFor(DEFAULT_HOUSE)).toBe(ZX85_MODEL)
    expect(modelIsProject(ZX85_MODEL, DEFAULT_HOUSE)).toBe(true)
    const plan = buildFloorPlan(ZX85_MODEL.house, 0)
    // build_home.py centres the house: offset = (L / 2, 0, −W / 2)
    expect([plan.L, plan.W]).toEqual([14, 13])
    expect(ZX85_MODEL.offset).toEqual([plan.L / 2, 0, -plan.W / 2])
  })

  it('brick projects show the brick model; a changed house gets the note', () => {
    const brick = applyProject(DEFAULT_HOUSE, 'brick193')
    expect(modelFor(brick)).toBe(BRICK_MODEL)
    expect(modelIsProject(BRICK_MODEL, brick)).toBe(true)
    expect(modelIsProject(ZX85_MODEL, { ...DEFAULT_HOUSE, length: 12 })).toBe(false)
  })

  it('only the 13 × 14 model has the structural frame view', () => {
    expect(ZX85_MODEL.frame).toBe(true)
    expect(BRICK_MODEL.frame).toBeFalsy()
  })

  it('the brick model keeps the plan its shots were measured on', () => {
    expect(buildFloorPlan(BRICK_MODEL.house, 0).W).toBeCloseTo(10.835, 3)
    expect(BRICK_MODEL.area).toBe(193.5)
    expect(ZX85_MODEL.area).toBe(computeQuantities(DEFAULT_HOUSE).geometry.netFloorArea)
  })

  it('every inside view of the 13 × 14 house stands in the room it is named after', () => {
    const at = (n: 1 | 2, id: string) => roomAt(ZX85_MODEL, n, ZX85_MODEL.roomViews[n].find((r) => r.id === id)!.shot.pos)
    expect(at(1, 'livingDining')).toBe('Living-dining')
    expect(at(1, 'kitchen')).toBe('Hall')
    expect(at(1, 'bedroom')).toBe('Bedroom')
    expect(at(2, 'master')).toBe('Master bedroom')
    expect(at(2, 'gallery')).toBe('Gallery')
    expect(at(2, 'bedroom3')).toBe('Bedroom 3')
    const stair = ZX85_MODEL.features.find((f) => f.id === 'stair')!.shot
    expect(roomAt(ZX85_MODEL, 1, stair.pos)).toBe('Hall')
  })
})
