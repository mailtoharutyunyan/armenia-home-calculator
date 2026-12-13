// The Zx85 house takes the plan of a real project (Z500 Zx85, fitted to
// 13 × 14 m without its garage). Checked by hand on the 12.4 × 13.4 m inside.
import { describe, it, expect } from 'vitest'
import { ZX85_HOUSE, DEFAULT_HOUSE, BRICK_HOUSE_3D, applyProject } from '../model/house'
import type { DiyWork, HouseParams } from '../model/house'
import { buildFloorPlan, planTakeoff, roomClear, templateKind } from './floorplan'
import { computeQuantities } from './quantities'
import { computeEstimate } from './pricing'
import { auditPlan } from './planAudit'
import { checkNorms } from './norms'
import { SEED_PRICES } from '../data/prices'

const p = ZX85_HOUSE
const plans = [buildFloorPlan(p, 0), buildFloorPlan(p, 1)]
const area = (r: { w: number; h: number }) => r.w * r.h

describe('шаблон планировки по реальному проекту', () => {
  it('комнаты каждого этажа заполняют дом внутри стен без щелей', () => {
    for (const pl of plans) expect(pl.rooms.reduce((a, r) => a + area(r), 0)).toBeCloseTo(12.4 * 13.4, 6)
  })

  it('второй свет 7.2 × 7.2 м: над гостиной-столовой и в перекрытии', () => {
    const hall = plans[0].rooms.find((r) => r.doubleHeight)!
    const voidRoom = plans[1].rooms.find((r) => r.open)!
    expect(area(hall)).toBeCloseTo(51.84, 6)
    expect([voidRoom.x, voidRoom.y, voidRoom.w, voidRoom.h]).toEqual([hall.x, hall.y, hall.w, hall.h])
    const g = computeQuantities(p).geometry
    expect(g.hallVoid).toBeCloseTo(51.84, 6)
    // общая площадь 2 × 166.16 − 51.84 = 280.48 м² — в пределах 300 м² порядка N 4.1
    expect(g.netFloorArea).toBeCloseTo(280.48, 6)
    expect(g.netFloorArea).toBeLessThanOrEqual(300)
    // 18.5% площади дома — в практике 12–20%
    expect(g.hallVoid / g.netFloorArea).toBeLessThan(0.2)
  })

  it('обе стороны зала больше его высоты 6 м', () => {
    const hall = plans[0].rooms.find((r) => r.doubleHeight)!
    expect(Math.min(hall.w, hall.h)).toBeGreaterThan(p.floorHeight * 2)
  })

  it('жилые комнаты не меньше 8 м², лестница берёт прямой марш 3.8 м', () => {
    for (const pl of plans) {
      for (const r of pl.rooms) {
        if (r.type === 'bedroom' || r.type === 'office' || r.type === 'living') expect(roomClear(r, pl).area, r.label).toBeGreaterThanOrEqual(8)
      }
      const stair = pl.rooms.find((r) => r.type === 'stair')!
      expect(Math.max(roomClear(stair, pl).w, roomClear(stair, pl).h)).toBeGreaterThanOrEqual(3.8)
    }
  })

  it('аудит и нормы не находят ошибок и предупреждений', () => {
    expect(auditPlan(p).filter((i) => i.level !== 'info')).toEqual([])
    expect(checkNorms(p, computeQuantities(p)).filter((w) => w.level !== 'info')).toEqual([])
  })

  it('двери по проекту: входная в тамбур, 11 полотен внизу и 7 наверху', () => {
    const t = plans.map(planTakeoff)
    expect(plans[0].doors.filter((d) => d.kind === 'entrance')).toHaveLength(1)
    expect(t[0].leafDoors).toBe(11)
    expect(t[1].leafDoors).toBe(7)
    // three bathrooms and an ensuite: guest, ground-floor bedroom, master, shared
    expect(t[0].baths + t[1].baths).toBe(4)
    // the gallery and the landing are railed along the void: 7.2 + 2.6 m on the
    // template, scaled to the house (its 14 m side is the front here)
    const pl = plans[1]
    const sx = (pl.L - 2 * pl.wall) / 12.4
    const sy = (pl.W - 2 * pl.wall) / 13.4
    expect(t[1].railing).toBeCloseTo(2.6 * sx + 7.2 * sy, 6)
  })

  it('итог дома по умолчанию закреплён', () => {
    const e = computeEstimate(computeQuantities(p), SEED_PRICES, p, 'typical')
    // 280.48 m² of house on the template plan, prices of 26.10.2026 with
    // rebar and the permit fee of 13.12.2026
    expect(Math.round(e.turnkey.total)).toBe(71691254)
  })

  it('дом владельца: панорамные окна 1.5 × 2.5 м с тройным стеклопакетом', () => {
    const q = computeQuantities(DEFAULT_HOUSE)
    const line = (k: string) => q.lines.filter((l) => l.key === k).reduce((a, l) => a + l.quantity, 0)
    expect(line('window_triple')).toBeCloseTo(66.5085, 6)
    expect(line('window_regular')).toBe(0)
    expect(line('window_vitrage')).toBeCloseTo(43.2415, 6)
    const e = computeEstimate(q, SEED_PRICES, DEFAULT_HOUSE, 'typical')
    expect(Math.round(e.turnkey.total)).toBe(75062448)
  })

  it('участок в Джрвеже: пошлина за разрешение по ставке села, а не Еревана', () => {
    const fee = (p: HouseParams) => computeQuantities(p).lines.filter((l) => l.key.startsWith('permit_fee')).map((l) => [l.key, l.quantity])
    expect(fee(DEFAULT_HOUSE)).toEqual([['permit_fee_village', 1]])
    expect(fee({ ...DEFAULT_HOUSE, permitAuthority: undefined })).toEqual([['permit_fee', 1]])
    expect(fee({ ...DEFAULT_HOUSE, permitAuthority: undefined, region: 'kotayk' })).toEqual([['permit_fee_town', 1]])
  })
})

describe('шаблон: границы применения и связка со сметой', () => {
  it('смета вычитает нарисованный проём, а не сохранённое поле', () => {
    for (const hallArea of [0, 30, 80]) {
      const g = computeQuantities({ ...p, hallArea }).geometry
      expect(g.hallVoid, String(hallArea)).toBeCloseTo(51.84, 6)
    }
  })

  it('маленький или большой дом получает генератор, а не растянутый шаблон', () => {
    expect(buildFloorPlan({ ...p, length: 8, width: 8 }, 0).rooms.some((r) => r.label === 'Тамбур')).toBe(false)
    expect(buildFloorPlan({ ...p, length: 20, width: 18 }, 0).rooms.some((r) => r.label === 'Тамбур')).toBe(false)
    expect(buildFloorPlan({ ...p, length: 14, width: 15 }, 0).rooms.some((r) => r.label === 'Тамбур')).toBe(true)
  })

  it('кладовая — хранение: без воды, радиатора и розеток; стена тамбура считается', () => {
    const t = planTakeoff(plans[0])
    // 3 fixtures in the guest and the bedroom bathrooms each, the kitchen 2, the boiler room 1
    expect(t.waterPoints).toBe(3 + 3 + 2 + 1)
    const pantry = plans[0].rooms.find((r) => r.label === 'Кладовая')!
    expect(pantry.type).toBe('wardrobe')
    // the vestibule door has a leaf, so the wall it hangs in is built
    const porch = plans[0].rooms.find((r) => r.label === 'Тамбур')!
    const withWall = planTakeoff({ ...plans[0], doors: plans[0].doors.filter((d) => d.kind !== 'interior' || Math.abs(d.pos - (porch.y)) > 1e-6) })
    expect(t.partitions - withWall.partitions).toBeCloseTo(porch.w, 6)
  })

  it('под камнем остаётся армирующий слой и клей', () => {
    const q = computeQuantities({ ...p, stoneFacadePct: 100 })
    const line = (k: string) => q.lines.filter((l) => l.key === k).reduce((a, l) => a + l.quantity, 0)
    expect(line('facade')).toBe(0)
    expect(line('stone_base')).toBeCloseTo(line('facade_travertine'), 6)
  })

  it('наливной пол заменяет ламинат только в сухих комнатах, плитка остаётся', () => {
    const line = (q: ReturnType<typeof computeQuantities>, k: string) =>
      q.lines.filter((l) => l.key === k).reduce((a, l) => a + l.quantity, 0)
    const base = computeQuantities(p)
    const floor = line(base, 'floor_finish')
    for (const [floorType, key] of [['polyurethane', 'floor_pu'], ['metallic', 'floor_metallic']] as const) {
      const q = computeQuantities({ ...p, floorType })
      expect(line(q, 'floor_finish')).toBe(0)
      expect(line(q, 'floor_tile')).toBeCloseTo(floor * 0.2, 6)
      expect(line(q, key)).toBeCloseTo(floor * 0.8, 6)
      // poured by the owner: the estimate carries materials only
      const e = computeEstimate(q, SEED_PRICES, { ...p, floorType })
      expect(e.lines.find((l) => l.key === key)!.labor).toBe(0)
    }
  })

  it('«делаю сам» убирает только работу выбранных строк, материалы остаются', () => {
    const q = computeQuantities(p)
    const base = computeEstimate(q, SEED_PRICES, p)
    const diy = { ...p, diyWorks: ['electric', 'plumbing', 'paint', 'tile'] as DiyWork[] }
    const e = computeEstimate(q, SEED_PRICES, diy)
    const lab = (est: typeof e, k: string) => est.lines.find((l) => l.key === k)!.labor
    for (const k of ['electrical', 'electrical_panel', 'plumbing', 'sewer_points', 'radiators', 'wall_tile']) expect(lab(e, k)).toBe(0)
    // licensed work stays paid
    for (const k of ['heating', 'gas_internal', 'lightning']) expect(lab(e, k)).toBe(lab(base, k))
    // painting is 3 500 of the 6 500 ֏/m² plaster labour; the tiled fifth of
    // the floor is 2 000 of its 4 800 ֏/m²
    expect(lab(e, 'plaster')).toBeCloseTo(lab(base, 'plaster') * (3000 / 6500), 6)
    expect(lab(e, 'floor_finish')).toBeCloseTo(lab(base, 'floor_finish') * (2800 / 4800), 6)
    expect(e.turnkey.material).toBeCloseTo(base.turnkey.material, 6)
    expect(e.turnkey.total).toBeLessThan(base.turnkey.total)
  })
})

describe('the brick house from its drawings (193.5 m²) and its full variant', () => {
  const h193: HouseParams = { ...BRICK_HOUSE_3D }
  const hFull: HouseParams = applyProject(BRICK_HOUSE_3D, 'brickFull')
  const geo = (p: HouseParams) => computeQuantities(p).geometry
  const price = (p: HouseParams) => computeEstimate(computeQuantities(p), SEED_PRICES, p).turnkey.total

  it('the 3D tab keeps the brick house on its drawn outline', () => {
    expect(BRICK_HOUSE_3D.planLayout).toBe('brick193')
    expect(templateKind(h193)).toBe('brick')
  })

  it('the calculator opens the 13 × 14 m Zx85 house on the 25 × 20 m plot', () => {
    expect(DEFAULT_HOUSE.planLayout).toBe('template')
    expect([DEFAULT_HOUSE.length, DEFAULT_HOUSE.width]).toEqual([13, 14])
    expect(DEFAULT_HOUSE.floors).toBe(2)
    expect(DEFAULT_HOUSE.plotArea).toBe(500)
    expect(templateKind(DEFAULT_HOUSE)).toBe('zx85')
  })

  it('the outline gives the drawn areas', () => {
    const g = geo(h193)
    // storeroom 3.85 × 1.775, kitchen-living 6.125 × 9.875, east block 7.78 × 9.21;
    // the storeroom overlaps the kitchen-living's wall by 0.25 × 0.815 and the
    // east block overlaps it by 0.155 × 9.21 − 0.96 … 9.21
    expect(g.footprint).toBeCloseTo(3.85 * 1.775 + 6.125 * 9.875 + 7.78 * 9.21 - 0.25 * 0.815 - 0.155 * (9.21 - 0.96), 0)
    // inside the walls: the 128.9 + 64.6 m² of the room schedules less the open
    // terrace (8.8), plus the partitions and the stair on both floors
    expect(g.netFloorArea).toBeGreaterThan(193.5 - 8.8)
    expect(g.netFloorArea).toBeLessThan(193.5 + 5)
  })

  it('a one-rectangle outline prices exactly like the rectangle', () => {
    const rect = { ...ZX85_HOUSE, footprint: { L: 14, W: 13, ground: [{ x: 0, y: 0, w: 14, h: 13 }], top: [{ x: 0, y: 0, w: 14, h: 13 }] } }
    expect(price(rect)).toBeCloseTo(price(ZX85_HOUSE), 0)
  })

  it('the parapet runs round both roofs: the ground outline off the top floor plus the top outline', () => {
    const flat = { ...h193, roof: 'flat' as const }
    const q = computeQuantities(flat)
    const coping = q.lines.find((l) => l.key === 'parapet_coping')!.quantity
    expect(coping).toBeGreaterThan(q.geometry.perimeter)
  })

  it('the full variant is larger and dearer, its rooms over the living-kitchen', () => {
    expect(geo(hFull).netFloorArea).toBeGreaterThan(geo(h193).netFloorArea + 30)
    expect(price(hFull)).toBeGreaterThan(price(h193))
  })

  it('the upper floor of the drawn house leaves roofs and draws ОК-5…ОК-8', () => {
    const up = buildFloorPlan(h193, 1)
    expect(up.roofs?.rects.length).toBeGreaterThan(0)
    expect(up.windows.map((w) => +w.len.toFixed(2)).sort()).toEqual([1.2, 2.6, 4.15, 4.25])
    expect(buildFloorPlan(h193, 0).windows).toHaveLength(5)
  })

  it('both plans pass the layout audit without errors', () => {
    for (const p of [h193, hFull]) expect(auditPlan(p).filter((i) => i.level === 'error')).toEqual([])
  })

  it('switching back to the Zx85 project prices it exactly as the Zx85 house', () => {
    const back = applyProject(h193, 'template')
    expect(back.footprint).toBeUndefined()
    expect(back.eng.insulationThickness).toBeUndefined()
    expect(price(back)).toBeCloseTo(price(ZX85_HOUSE), 0)
  })

  it('a rectangle with a partial top floor keeps the step in its parapet', () => {
    const p = { ...ZX85_HOUSE, doubleHeightHall: false, roof: 'flat' as const, topFloorShare: 0.5 }
    const q = computeQuantities(p)
    const coping = q.lines.find((l) => l.key === 'parapet_coping')!.quantity
    expect(coping).toBeCloseTo(q.geometry.perimeter + p.width, 6)
  })
})
