// Dumps the calculator's default house (13 × 14 m, the Z500 Zx85 plan with
// its double-height hall) to plan.json for build_home.py.
import { writeFileSync } from 'node:fs'
import { DEFAULT_HOUSE } from '../../../src/model/house'
import { buildFloorPlan, usesTemplate } from '../../../src/engine/floorplan'
const p = DEFAULT_HOUSE
const floors = [0, 1].map((i) => buildFloorPlan(p, i, undefined, { lang: 'en' }))
const out = { params: { length: p.length, width: p.width, frontSide: p.frontSide, floors: p.floors, floorHeight: p.floorHeight, wall: p.wallThickness, roof: p.roof, hallArea: p.hallArea, template: usesTemplate(p) }, floors }
writeFileSync(`${process.env.HOME3D ?? `${process.env.HOME}/Desktop/home-3d`}/plan.json`, JSON.stringify(out, null, 1))
console.log(JSON.stringify(out.params), floors.map((f) => `${f.L}x${f.W} rooms=${f.rooms.length} win=${f.windows.length} doors=${f.doors.length}`))
