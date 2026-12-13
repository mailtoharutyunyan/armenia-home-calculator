"""Build the house from the calculator's floor plans and export it for Twinmotion.

Run headless:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python build_home.py

Input:  plan.json  (written by tools/render/blender/export_home.ts)
Output: home.fbx, home.glb, home.blend, renders/*.png,
        Home_14x13_Substitution.csv (Twinmotion material substitution table)

Plan coordinates: x to the right, y from the back wall (0) to the main facade (W),
metres. Blender: X = x, Y = W - y, so the main facade faces -Y. 1 unit = 1 m, and
every face gets real-world UVs, so Twinmotion textures come out at true scale.
"""

import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

# Data (assets, plan.json, outputs) lives in the working folder ~/Desktop/home-3d
# (override with HOME3D); the scripts themselves live in the calculator repo.
HERE = os.environ.get("HOME3D", os.path.expanduser("~/Desktop/home-3d"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from interior import furnish  # noqa: E402
PLAN = json.load(open(os.path.join(HERE, "plan.json")))
P = PLAN["params"]
F0, F1 = PLAN["floors"]
L, W = F0["L"], F0["W"]
WALL = F0["wall"]
PART = F0["partition"]

# Levels. The calculator gives a 3 m storey; slab and finish build-ups are ours.
SLAB = 0.20
FINISH = 0.02
PLINTH = 0.45  # ground floor level above the ground outside
FFL = [PLINTH, PLINTH + P["floorHeight"]]  # finished floor levels
CEIL = [FFL[1] - SLAB - FINISH, FFL[1] + P["floorHeight"] - SLAB - FINISH]  # slab soffits
ROOF_TOP = CEIL[1] + SLAB
SKIN = 0.03  # facade render / stone cladding

# Window sill and head by the room behind it, as on a facade drawing. Owner's
# spec (12.2026): habitable rooms get panoramic triple-glazed windows, 1.5 m
# wide and 2.5 m of glass from just above the floor, the head under the 0.4 m
# perimeter beam (its soffit is at FFL + 2.58). The kitchen keeps its sill
# above the worktop (1.5 m wide too), bathrooms and service rooms keep a high
# 1.4 m strip for privacy.
PANORAMIC = ("living", "living_kitchen", "bedroom", "office", "corridor", "hall")
PANO_W = 1.5
WIN_DEFAULT = (0.05, 2.55)
WIN_BY_ROOM = {"kitchen": (1.05, 2.55), "bath": (1.6, 2.4), "utility": (1.6, 2.4), "wardrobe": (1.6, 2.4)}
WIN_ALIGN = 0.9  # m, an upper window this close to the one below moves over it
WIN_CLEAR = 0.15  # m, a widened window keeps this from a room's wall line
# Glazed doors in place of a window, as (floor, side, plan start to 0.1 m): the
# living room's side window opens on to the summer kitchen.
FRENCH_DOORS = {(0, "left", 7.0)}
FRAME_DEPTH = 0.12  # triple glazing: a deeper frame and two visible panes
DOOR_H, ENTRANCE_H = 2.1, 2.4
RAIL_H = 1.0

# Two-flight stair inside the calculator's stair box: 18 risers per storey.
RISERS = 18
TREAD = 0.27
STAIR_LANDING = 1.15  # m, landing at the back wall


# --------------------------------------------------------------------------- geometry

class Scene:
    """Boxes collected per (group, material), written as one mesh each."""

    def __init__(self):
        self.parts = {}

    def box(self, group, mat, x0, x1, y0, y1, z0, z1):
        """A box in plan coordinates (y from the back wall)."""
        if x1 - x0 < 1e-4 or y1 - y0 < 1e-4 or z1 - z0 < 1e-4:
            return
        self.parts.setdefault((group, mat), []).append((x0, x1, W - y1, W - y0, z0, z1))


S = Scene()


def wall_run(group, mat, axis, a0, a1, c0, c1, z0, z1, openings):
    """A straight wall from a0 to a1 along `axis`, c0..c1 across it, with
    openings (start, end, bottom, top) cut out. Openings may sit above each
    other (a window on each storey): the wall is cut into strips at every
    opening edge, and each strip keeps what no opening takes."""
    cuts = sorted({a0, a1, *[v for s, e, _, _ in openings for v in (s, e) if a0 < v < a1]})
    for s, e in zip(cuts, cuts[1:]):
        mid = (s + e) / 2
        holes = sorted((zb, zt) for os, oe, zb, zt in openings if os < mid < oe)
        z = z0
        for zb, zt in holes:
            piece(group, mat, axis, s, e, c0, c1, z, max(z, min(zb, z1)))
            z = max(z, zt)
        piece(group, mat, axis, s, e, c0, c1, z, z1)


def piece(group, mat, axis, a0, a1, c0, c1, z0, z1):
    if axis == "x":
        S.box(group, mat, a0, a1, c0, c1, z0, z1)
    else:
        S.box(group, mat, c0, c1, a0, a1, z0, z1)


def window_frame(group, axis, s, e, c, zb, zt, prof=0.06, depth=0.10, panes=1):
    """Glass and a dark frame centred at wall line c. Two panes 4 cm apart
    read as triple glazing; the middle pane would add triangles, not looks."""
    c0, c1 = c - depth / 2, c + depth / 2
    piece(group, "Window_Frame", axis, s, s + prof, c0, c1, zb, zt)
    piece(group, "Window_Frame", axis, e - prof, e, c0, c1, zb, zt)
    piece(group, "Window_Frame", axis, s + prof, e - prof, c0, c1, zb, zb + prof)
    piece(group, "Window_Frame", axis, s + prof, e - prof, c0, c1, zt - prof, zt)
    if panes == 1:
        piece(group, "Glass", axis, s + prof, e - prof, c - 0.01, c + 0.01, zb + prof, zt - prof)
    else:
        for g in (-0.02, 0.02):
            piece(group, "Glass", axis, s + prof, e - prof, c + g - 0.005, c + g + 0.005, zb + prof, zt - prof)
    if e - s >= 1.2:  # two leaves
        m = (s + e) / 2
        piece(group, "Window_Frame", axis, m - prof / 2, m + prof / 2, c0, c1, zb, zt)


def rect_minus(outer, holes):
    """outer minus holes as a list of rectangles (x0, x1, y0, y1)."""
    xs = sorted({outer[0], outer[1], *[v for h in holes for v in h[:2] if outer[0] < v < outer[1]]})
    ys = sorted({outer[2], outer[3], *[v for h in holes for v in h[2:] if outer[2] < v < outer[3]]})
    out = []
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            cx, cy = (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2
            if not any(h[0] < cx < h[1] and h[2] < cy < h[3] for h in holes):
                out.append((xs[i], xs[i + 1], ys[j], ys[j + 1]))
    return out


# --------------------------------------------------------------------------- the house

LIVING = next(r for r in F0["rooms"] if r.get("doubleHeight"))
STAIR = next(r for r in F0["rooms"] if r["type"] == "stair")
HALL_FRONT = (LIVING["x"], LIVING["x"] + LIVING["w"])  # glazed double-height front

# Owner's change to the site's plan: no separate hall on the ground floor. Its
# space joins the living room, open to the stair and the corridor; the wall and
# the door between them go. Rooms of one zone get no partition between them.
LIVING["zone"] = "living"
for r in F0["rooms"]:
    if r["type"] == "hall" and r["label"] == "Hall":
        r.update(type="living", label="Living-dining", zone="living")

# Stair geometry inside the stair box, clear of its partitions.
sx0, sx1 = STAIR["x"] + PART / 2, STAIR["x"] + STAIR["w"] - PART / 2
sy0 = STAIR["y"] + (PART / 2 if STAIR["y"] > WALL + 1e-6 else 0)
flight_run = (RISERS // 2 - 1) * TREAD
landing_y1 = sy0 + STAIR_LANDING
stair_front = landing_y1 + flight_run  # where flight 1 starts and flight 2 arrives
spine = (sx0 + sx1) / 2
flight1 = (sx0, spine - 0.05)  # up, towards the back
flight2 = (spine + 0.05, sx1)  # up again, towards the front
rise = P["floorHeight"] / RISERS


def room_behind(plan, side, at):
    """The room whose external wall on `side` holds a point `at` along it."""
    for r in plan["rooms"]:
        lo, hi = room_span(r, side)
        edge = {"top": abs(r["y"] - WALL), "bottom": abs(r["y"] + r["h"] - (W - WALL)),
                "left": abs(r["x"] - WALL), "right": abs(r["x"] + r["w"] - (L - WALL))}[side]
        if edge < 1e-3 and lo <= at <= hi:
            return r
    return None


def room_span(r, side):
    if r is None:
        return (-1e9, 1e9)
    return (r["x"], r["x"] + r["w"]) if side in ("top", "bottom") else (r["y"], r["y"] + r["h"])


WINDOWS = []  # every window as built (exterior_walls), for the furniture and the counts


def exterior_walls():
    # windows per wall, from the calculator, both storeys
    ops = {"top": [], "bottom": [], "left": [], "right": []}
    below = {"top": [], "bottom": [], "left": [], "right": []}  # ground floor window centres
    for f, plan in enumerate((F0, F1)):
        for w in plan["windows"]:
            side, n = w["side"], w["len"]
            start = w["x"] if side in ("top", "bottom") else w["y"]
            if side == "bottom" and HALL_FRONT[0] <= start <= HALL_FRONT[1]:
                continue  # the hall front is one glazed wall, built below
            room = room_behind(plan, side, start + n / 2)
            kind = room["type"] if room else "living"
            sill, head = WIN_BY_ROOM.get(kind, WIN_DEFAULT)
            door = (f, side, round(start, 1)) in FRENCH_DOORS
            if door:
                sill = 0
            if kind in PANORAMIC or kind == "kitchen":
                start, n = start + n / 2 - PANO_W / 2, PANO_W  # widened about its centre
            lo, hi = room_span(room, side)
            if f == 0:
                below[side].append(start + n / 2)
            else:
                # stack it over the window below when it still fits its room
                near = min(below[side], key=lambda b: abs(b - start - n / 2), default=None)
                if near is not None and abs(near - start - n / 2) <= WIN_ALIGN and lo + 0.25 <= near - n / 2 and near + n / 2 <= hi - 0.25:
                    start = near - n / 2
            if start < lo + WIN_CLEAR or start + n > hi - WIN_CLEAR:
                clamped = min(max(start, lo + WIN_CLEAR), hi - WIN_CLEAR - n)
                print(f"window clamped: floor {f + 1} {side} {room['label']} {start:.2f} -> {clamped:.2f}")
                start = clamped
            ops[side].append((start, start + n, FFL[f] + sill, FFL[f] + head))
            WINDOWS.append({"floor": f, "side": side, "start": start, "end": start + n, "sill": sill, "head": head,
                            "room": room["label"] if room else "", "panoramic": kind in PANORAMIC, "door": door,
                            "open": bool(room and room.get("open"))})
    entrance = next(d for d in F0["doors"] if d["kind"] == "entrance")
    ops["bottom"].append((entrance["start"], entrance["start"] + entrance["w"], FFL[0], FFL[0] + ENTRANCE_H))
    ops["bottom"].append((HALL_FRONT[0], HALL_FRONT[1], 0, CEIL[1]))

    top = CEIL[1]
    runs = {
        "top": ("x", 0, L, 0, WALL),
        "bottom": ("x", 0, L, W - WALL, W),
        "left": ("y", WALL, W - WALL, 0, WALL),
        "right": ("y", WALL, W - WALL, L - WALL, L),
    }
    for side, (axis, a0, a1, c0, c1) in runs.items():
        outer_is_low = side in ("top", "left")
        core = (c0 + SKIN, c1) if outer_is_low else (c0, c1 - SKIN)
        skin = (c0, c0 + SKIN) if outer_is_low else (c1 - SKIN, c1)
        # corners: the front and back skins run the full length and cover the
        # corners; the side skins stop at them, so no two faces coincide
        sa0, sa1 = (a0 - WALL + SKIN, a1 + WALL - SKIN) if axis == "y" else (a0, a1)
        wall_run("Walls_Exterior", "Wall_Interior_Plaster", axis, a0, a1, *core, 0, top, ops[side])
        wall_run("Facade", "Facade_Plaster", axis, sa0, sa1, *skin, PLINTH, top, ops[side])
        wall_run("Facade", "Plinth_Basalt", axis, sa0, sa1, *skin, 0, PLINTH, ops[side])
        mid = (c0 + c1) / 2
        out = (c0 - 0.06, mid) if outer_is_low else (mid, c1 + 0.06)
        for s, e, zb, zt in ops[side]:
            if (s, e) == HALL_FRONT or zb == FFL[0] and zt == FFL[0] + ENTRANCE_H:
                continue
            window_frame("Windows", axis, s, e, mid, zb, zt, depth=FRAME_DEPTH, panes=2)
            piece("Windows", "Window_Frame", axis, s - 0.03, e + 0.03, *out, zb - 0.04, zb)  # outer sill
        # fall guard: frameless glass inside every upstairs window that starts at
        # the floor, 1 m high, set in the inner reveal (none over the hall void)
        inner = c1 - 0.05 if outer_is_low else c0 + 0.05
        for w in WINDOWS:
            if w["side"] == side and w["floor"] == 1 and w["sill"] < 0.5 and not w["open"]:
                railing("Railings_F2", axis, w["start"], w["end"], inner, FFL[1])

    # glazed double-height hall front: mullions every ~1.3 m, slab band between storeys
    x0, x1 = HALL_FRONT
    c = W - WALL / 2
    bays = max(1, round((x1 - x0) / 1.3))
    for i in range(bays + 1):
        x = x0 + (x1 - x0) * i / bays
        S.box("Windows", "Window_Frame", x - 0.04, x + 0.04, c - 0.08, c + 0.08, 0, CEIL[1])
    for z0, z1 in ((PLINTH - 0.06, PLINTH), (CEIL[1] - 0.08, CEIL[1])):
        S.box("Windows", "Window_Frame", x0, x1, c - 0.08, c + 0.08, z0, z1)
    S.box("Facade", "Facade_Plaster", x0, x1, W - WALL, W, CEIL[0], FFL[1])  # slab edge band
    for z0, z1 in ((PLINTH, CEIL[0]), (FFL[1], CEIL[1])):
        for g in (-0.02, 0.02):  # triple glazing: outer and inner panes
            S.box("Windows", "Glass", x0, x1, c + g - 0.005, c + g + 0.005, z0, z1)
    S.box("Facade", "Plinth_Basalt", x0, x1, W - WALL, W, 0, PLINTH)

    # canopy over the hall glazing at the upper floor, as on the site's facade concept
    S.box("Facade", "Canopy_White", -0.3, x1 + 0.1, W, W + 0.9, CEIL[0] - 0.05, FFL[1])

    # travertine pier around the entrance (site's facade concept)
    pier = (x1, x1 + 1.95)
    ent = (entrance["start"], entrance["start"] + entrance["w"], FFL[0], FFL[0] + ENTRANCE_H)
    wall_run("Facade", "Facade_Travertine", "x", *pier, W, W + 0.04, PLINTH, CEIL[1], [ent])

    # entrance: door leaf, landing, step and canopy
    es, ew = entrance["start"], entrance["w"]
    S.box("Doors", "Door_Entrance", es, es + ew, W - WALL / 2 - 0.03, W - WALL / 2 + 0.03, FFL[0], FFL[0] + ENTRANCE_H)
    S.box("Site", "Paving_Stone", pier[0] - 0.2, pier[1] + 0.4, W, W + 1.4, 0, PLINTH - 0.15)
    S.box("Site", "Paving_Stone", pier[0] - 0.2, pier[1] + 0.4, W + 1.4, W + 1.75, 0, PLINTH - 0.30)
    S.box("Facade", "Canopy_White", pier[0] - 0.2, pier[1] + 0.4, W, W + 1.5, FFL[0] + 2.75, FFL[0] + 2.9)

    # glazed doors to the summer kitchen: its paving is 6 cm above the ground,
    # the floor inside 0.45 m, so two basalt treads (three 13 cm rises) lead up
    for w in WINDOWS:
        if w["door"] and w["side"] == "left":
            ground, rise = 0.06, (FFL[0] - 0.06) / 3
            y0, y1 = w["start"] - 0.05, w["end"] + 0.05
            S.box("Site", "Plinth_Basalt", -0.8, 0, y0, y1, ground, ground + rise)
            S.box("Site", "Plinth_Basalt", -0.4, 0, y0, y1, ground + rise, ground + 2 * rise)
    glazed = sum((w["end"] - w["start"]) * (w["head"] - w["sill"]) for w in WINDOWS)
    front = (x1 - x0) * (CEIL[0] - PLINTH + CEIL[1] - FFL[1])
    for f in (0, 1):
        print(f"floor {f + 1}: {sum(w['floor'] == f and w['panoramic'] for w in WINDOWS)} panoramic windows")
    print(f"window openings {glazed:.2f} m2, glazed hall front {front:.2f} m2, total {glazed + front:.2f} m2")
    return ops


def wet_room_tiles(ops):
    """Bathrooms tiled floor to ceiling, around their doors and windows."""
    T = 0.012
    for f, plan in enumerate((F0, F1)):
        for r in plan["rooms"]:
            if r["type"] != "bath":
                continue
            x0, x1, y0, y1 = r["x"], r["x"] + r["w"], r["y"], r["y"] + r["h"]
            sides = (  # side, wall line, run axis, run span, face, direction into the room
                ("top", y0, "x", (x0, x1), WALL if abs(y0 - WALL) < 1e-3 else y0 + PART / 2, 1),
                ("bottom", y1, "x", (x0, x1), W - WALL if abs(y1 - (W - WALL)) < 1e-3 else y1 - PART / 2, -1),
                ("left", x0, "y", (y0, y1), WALL if abs(x0 - WALL) < 1e-3 else x0 + PART / 2, 1),
                ("right", x1, "y", (y0, y1), L - WALL if abs(x1 - (L - WALL)) < 1e-3 else x1 - PART / 2, -1),
            )
            for side, line, axis, (a0, a1), face, sgn in sides:
                orient = "h" if axis == "x" else "v"
                holes = [(d["start"], d["start"] + d["w"], FFL[f], FFL[f] + DOOR_H) for d in plan["doors"]
                         if d["orient"] == orient and abs(d["pos"] - line) < 0.02 and a0 - 0.02 <= d["start"] <= a1]
                holes += [o for o in ops[side] if FFL[f] <= o[2] < CEIL[f]]
                c0, c1 = sorted((face, face + sgn * T))
                wall_run(f"Bath_F{f + 1}", "Bath_Wall_Tile", axis, a0 + PART / 2, a1 - PART / 2, c0, c1, FFL[f], CEIL[f], holes)


def slabs_and_roof():
    inner = (WALL, L - WALL, WALL, W - WALL)
    S.box("Structure", "Concrete", *inner, 0, PLINTH - FINISH)
    hall_void = (LIVING["x"], LIVING["x"] + LIVING["w"] - PART / 2, LIVING["y"] + PART / 2, W - WALL)
    stair_hole = (sx0, sx1, sy0, stair_front)
    for r in rect_minus(inner, [hall_void, stair_hole]):
        S.box("Structure", "Ceiling_Paint", *r, CEIL[0], CEIL[0] + SLAB)
    # roof: slab with a 0.5 m overhang and an attic parapet on the wall line
    S.box("Structure", "Canopy_White", -0.5, L + 0.5, -0.5, W + 0.5, CEIL[1], ROOF_TOP + 0.08)
    t = 0.25
    for b in ((0, L, 0, t), (0, L, W - t, W), (0, t, t, W - t), (L - t, L, t, W - t)):
        S.box("Structure", "Facade_Plaster", *b, ROOF_TOP + 0.08, ROOF_TOP + 0.7)
    for b in ((-0.03, L + 0.03, -0.03, t + 0.03), (-0.03, L + 0.03, W - t - 0.03, W + 0.03),
              (-0.03, t + 0.03, t, W - t), (L - t - 0.03, L + 0.03, t, W - t)):
        S.box("Structure", "Metal_Dark", *b, ROOF_TOP + 0.7, ROOF_TOP + 0.73)  # parapet coping
    S.box("Structure", "Roof_Gravel", t, L - t, t, W - t, ROOF_TOP + 0.08, ROOF_TOP + 0.12)


FLOOR_MAT = {
    "bath": "Floor_Tile", "kitchen": "Floor_Tile", "utility": "Floor_Tile", "hall": "Floor_Tile",
    "dining": "Floor_Tile", "stair": "Floor_Tile",
}


def floors_finish():
    for f, plan in enumerate((F0, F1)):
        for r in plan["rooms"]:
            if r.get("open"):
                continue
            x0, x1, y0, y1 = r["x"], r["x"] + r["w"], r["y"], r["y"] + r["h"]
            if f == 1 and r["type"] == "stair":
                y0 = stair_front  # the rest of the stair box is the stairwell
            mat = FLOOR_MAT.get(r["type"], "Floor_Laminate")
            S.box(f"Floors_F{f + 1}", mat, x0, x1, y0, y1, FFL[f] - FINISH, FFL[f])


def shared_edges(a, b, e=0.02):
    """Shared wall between two rooms: (axis of the wall run, line, start, end)."""
    oy = (max(a["y"], b["y"]), min(a["y"] + a["h"], b["y"] + b["h"]))
    ox = (max(a["x"], b["x"]), min(a["x"] + a["w"], b["x"] + b["w"]))
    if oy[1] - oy[0] > e:
        for xa, xb in ((a["x"] + a["w"], b["x"]), (a["x"], b["x"] + b["w"])):
            if abs(xa - xb) < e:
                return "y", xa, *oy
    if ox[1] - ox[0] > e:
        for ya, yb in ((a["y"] + a["h"], b["y"]), (a["y"], b["y"] + b["h"])):
            if abs(ya - yb) < e:
                return "x", ya, *ox
    return None


def glass_between(a, b, axis, line):
    for r, other in ((a, b), (b, a)):
        side = r.get("glassSide")
        if not side:
            continue
        pos = {"top": r["y"], "bottom": r["y"] + r["h"], "left": r["x"], "right": r["x"] + r["w"]}[side]
        if abs(pos - line) < 0.02 and (axis == "x") == (side in ("top", "bottom")):
            return True
    return False


def partitions():
    for f, plan in enumerate((F0, F1)):
        z0, z1 = FFL[f] - FINISH, CEIL[f]
        rooms = plan["rooms"]
        group = f"Walls_F{f + 1}"
        for i in range(len(rooms)):
            for j in range(i + 1, len(rooms)):
                a, b = rooms[i], rooms[j]
                if a.get("open") and b.get("open"):
                    continue
                if a.get("zone") and a.get("zone") == b.get("zone"):
                    continue
                edge = shared_edges(a, b)
                if not edge:
                    continue
                axis, line, s, e = edge
                c0, c1 = line - PART / 2, line + PART / 2
                if a.get("open") or b.get("open"):
                    room = b if a.get("open") else a
                    if room["type"] in ("hall", "corridor"):
                        railing(f"Railings_F{f + 1}", axis, s, e, line, FFL[f])
                        continue
                if glass_between(a, b, axis, line):
                    window_frame(group, axis, s, e, line, FFL[f], z1, prof=0.05, depth=PART)
                    continue
                orient = "v" if axis == "y" else "h"
                ops = []
                for d in plan["doors"]:
                    if d["orient"] == orient and abs(d["pos"] - line) < 0.02 and s - 0.02 <= d["start"] <= e:
                        ops.append((d["start"], d["start"] + d["w"], FFL[f], FFL[f] + DOOR_H))
                        door_frame(group.replace("Walls", "Doors"), axis, d, c0, c1, FFL[f])
                        if d["kind"] == "interior":
                            door_leaf(group.replace("Walls", "Doors"), d, FFL[f])
                wall_run(group, "Wall_Interior_Plaster", axis, s - PART / 2, e + PART / 2, c0, c1, z0, z1, ops)


def door_frame(group, axis, d, c0, c1, ffl, w=0.06):
    """Casing around a doorway, standing 15 mm proud of both wall faces."""
    s, e = d["start"], d["start"] + d["w"]
    c0, c1 = c0 - 0.015, c1 + 0.015
    piece(group, "Door_Frame", axis, s - w, s, c0, c1, ffl, ffl + DOOR_H + w)
    piece(group, "Door_Frame", axis, e, e + w, c0, c1, ffl, ffl + DOOR_H + w)
    piece(group, "Door_Frame", axis, s, e, c0, c1, ffl + DOOR_H, ffl + DOOR_H + w)


def door_leaf(group, d, ffl):
    """Interior door leaf, standing open at 90 degrees from its hinge."""
    t, w, sgn = 0.04, d["w"], d["swing"]
    a, b = sorted((d["pos"], d["pos"] + sgn * w))
    if d["orient"] == "v":
        S.box(group, "Door_Interior", a, b, d["start"], d["start"] + t, ffl, ffl + DOOR_H)
    else:
        S.box(group, "Door_Interior", d["start"], d["start"] + t, a, b, ffl, ffl + DOOR_H)


def railing(group, axis, s, e, line, ffl):
    piece(group, "Glass", axis, s, e, line - 0.01, line + 0.01, ffl + 0.05, ffl + RAIL_H - 0.05)
    piece(group, "Railing_Steel", axis, s, e, line - 0.03, line + 0.03, ffl + RAIL_H - 0.05, ffl + RAIL_H)


def stair():
    g = "Stair"
    for i in range(1, RISERS // 2):  # flight 1: up towards the back wall
        y1 = stair_front - (i - 1) * TREAD
        S.box(g, "Stair_Wood", *flight1, y1 - TREAD, y1, FFL[0], FFL[0] + i * rise)
    zl = FFL[0] + (RISERS // 2) * rise
    S.box(g, "Stair_Wood", sx0, sx1, sy0, landing_y1, zl - 0.25, zl)
    for i in range(RISERS // 2 + 1, RISERS):  # flight 2: up towards the front
        y0 = landing_y1 + (i - RISERS // 2 - 1) * TREAD
        top = FFL[0] + i * rise
        S.box(g, "Stair_Wood", *flight2, y0, y0 + TREAD, top - rise - 0.18, top)
    # spine wall between the flights, rising as a parapet on the upper floor
    S.box(g, "Wall_Interior_Plaster", spine - 0.05, spine + 0.05, landing_y1, stair_front, FFL[0], FFL[1] + RAIL_H)
    # guard along the stairwell at the upper floor, beside the flight going down
    railing("Railings_F2", "x", flight1[0], flight1[1], stair_front, FFL[1])


# --------------------------------------------------------------------------- frame

# A schematic reinforced-concrete frame for the viewer to show on demand: a
# diagram of where columns and beams would go, not a structural design.
# Columns stand where walls of the plan meet on the main wall lines, beams run
# under both slabs along those lines between them.
COL = 0.4  # column section and beam width, m
SPAN_MAX = 6.0  # a longer span along a wall gets a column at a wall junction on it
GRID_MIN = 4.5  # m of wall (both storeys) that makes a wall line a grid line
GRID_MERGE = 0.6  # wall lines closer than this share one grid line
JOIN = 0.25  # how far a wall may stop short of a line and still meet it


def wall_lines():
    """Walls of both storeys by line: {(orient, pos): [(floor, a0, a1)]}.
    orient as for doors: "v" is a wall at x = pos along y, "h" one at y = pos.
    Outer walls are on their axis; the glazed hall front is not a wall."""
    runs = {}

    def add(orient, pos, f, a0, a1):
        key = next((k for k in runs if k[0] == orient and abs(k[1] - pos) < 0.02), (orient, pos))
        runs.setdefault(key, []).append((f, a0, a1))

    for f, plan in enumerate((F0, F1)):
        add("v", WALL / 2, f, 0, W)
        add("v", L - WALL / 2, f, 0, W)
        add("h", WALL / 2, f, 0, L)
        add("h", W - WALL / 2, f, 0, HALL_FRONT[0])
        add("h", W - WALL / 2, f, HALL_FRONT[1], L)
        rooms = plan["rooms"]
        for i, a in enumerate(rooms):
            for b in rooms[i + 1:]:
                if a.get("open") and b.get("open") or a.get("zone") and a.get("zone") == b.get("zone"):
                    continue
                if (a.get("open") or b.get("open")) and (b if a.get("open") else a)["type"] in ("hall", "corridor"):
                    continue  # a railing over the void, not a wall
                edge = shared_edges(a, b)
                if edge:
                    axis, line, s, e = edge
                    add("v" if axis == "y" else "h", line, f, s, e)
    return runs


def covered(segs, a, b):
    """Length of a..b covered by the union of segs [(a0, a1)]."""
    total, cur = 0.0, a
    for s, e in sorted(segs):
        s, e = max(s, cur), min(e, b)
        if e > s:
            total += e - s
            cur = e
    return total


def structural_frame():
    runs = wall_lines()
    void = (LIVING["x"], LIVING["x"] + LIVING["w"], LIVING["y"], W)  # double-height hall

    # grid lines: the long wall lines, with near-parallel short ones folded in
    grid = {"v": [], "h": []}  # [pos, [member positions]]
    for (o, pos), segs in sorted(runs.items(), key=lambda kv: -covered([s[1:] for s in kv[1]], -1, 99)):
        g = next((g for g in grid[o] if abs(g[0] - pos) < GRID_MERGE), None)
        if g:
            g[1].append(pos)
        elif covered([s[1:] for s in segs], -1, 99) >= GRID_MIN:
            grid[o].append([pos, [pos]])

    def segs_on(o, members, floors=(0, 1)):
        return [(a0, a1) for (oo, p), segs in runs.items() if oo == o and any(abs(p - m) < 0.02 for m in members)
                for f, a0, a1 in segs if f in floors]

    def wall_at(o, members, t):
        return any(a0 - JOIN <= t <= a1 + JOIN for a0, a1 in segs_on(o, members))

    def opening(o, pos, t, half=COL / 2 + 0.1):
        """Whether a window or door of either storey is in the way of a column at t."""
        side = {("v", WALL / 2): "left", ("v", L - WALL / 2): "right", ("h", WALL / 2): "top", ("h", W - WALL / 2): "bottom"}
        side = next((s for (oo, p), s in side.items() if oo == o and abs(p - pos) < 1e-3), None)
        if any(w["side"] == side and w["start"] < t + half and w["end"] > t - half for w in WINDOWS):
            return True
        return any(d["orient"] == o and abs(d["pos"] - pos) < GRID_MERGE and d["start"] < t + half and d["start"] + d["w"] > t - half
                   for plan in (F0, F1) for d in plan["doors"])

    def clear(x, y):
        return not opening("v", x, y) and not opening("h", y, x)

    # columns where walls on two grid lines meet, unless a window or a door is
    # there (the span check below then finds a pier for one)
    cols = set()
    for gx, mx in grid["v"]:
        for gy, my in grid["h"]:
            if wall_at("v", mx, gy) and wall_at("h", my, gx) and clear(gx, gy):
                cols.add((round(gx, 3), round(gy, 3)))
    for c in ((void[0], void[2]), (void[1], void[2])):  # corners of the void's open edge
        snap = (min((g[0] for g in grid["v"]), key=lambda p: abs(p - c[0])),
                min((g[0] for g in grid["h"]), key=lambda p: abs(p - c[1])))
        cols.add((round(snap[0], 3), round(snap[1], 3)))

    def on_line(o, pos):
        return sorted(c[1] if o == "v" else c[0] for c in cols if abs((c[0] if o == "v" else c[1]) - pos) < 1e-3)

    # spans over SPAN_MAX along a wall: a column where another wall meets it,
    # as near the middle of the span as there is one
    for o, cross in (("v", "h"), ("h", "v")):
        for pos, members in grid[o]:
            changed = True
            while changed:
                changed = False
                pts = on_line(o, pos)
                for a, b in zip(pts, pts[1:]):
                    if b - a <= SPAN_MAX or covered(segs_on(o, members), a, b) < (b - a) / 2:
                        continue
                    meets = [p for (oo, p), segs in runs.items() if oo == cross and a + 1 < p < b - 1
                             and any(s0 - JOIN <= pos <= s1 + JOIN for _, s0, s1 in segs)
                             and clear(*((pos, p) if o == "v" else (p, pos)))]
                    if meets:
                        t = min(meets, key=lambda p: abs(p - (a + b) / 2))
                    else:  # nothing meets it: the solid wall nearest the middle
                        steps = [(a + b) / 2 + k * 0.05 * sgn for k in range(int((b - a) / 0.1) - 20) for sgn in (1, -1)]
                        t = next((t for t in steps if wall_at(o, members, t) and clear(*((pos, t) if o == "v" else (t, pos)))), None)
                        if t is None:
                            continue
                    cols.add((round(pos, 3), round(t, 3)) if o == "v" else (round(t, 3), round(pos, 3)))
                    changed = True
                    break

    g, h = "Frame", COL / 2
    for x, y in sorted(cols):
        S.box(g, "Frame_Concrete", x - h, x + h, y - h, y + h, 0, ROOF_TOP)

    # beams under each slab between the columns of a line, where a wall stands
    # under or over it, along the void's open edges, and a deep one over the
    # glazed hall front, which has no wall to stand on
    # A line whose end column gave way to a window still has its beam run on to
    # the outer wall's beam.
    beams = 0
    for o in ("v", "h"):
        cross = [p for p, _ in grid["h" if o == "v" else "v"]]
        for pos, members in grid[o]:
            pts = sorted(set(on_line(o, pos)) | {e for e in (min(cross), max(cross)) if wall_at(o, members, e)})
            for a, b in zip(pts, pts[1:]):
                void_edge = (o == "h" and abs(pos - void[2]) < GRID_MERGE and void[0] - 0.3 <= a and b <= void[1] + 0.3
                             or o == "v" and abs(pos - void[1]) < GRID_MERGE and void[2] - 0.3 <= a and b <= void[3] + 0.3)
                front = o == "h" and abs(pos - (W - WALL / 2)) < 1e-3 and covered([HALL_FRONT], a, b) > (b - a) / 2
                for k, floors in ((0, (0, 1)), (1, (1,))):
                    top = CEIL[k] + SLAB
                    if front:
                        if k == 0:
                            continue  # the hall is open to the roof here
                        z0 = top - 0.6
                    elif void_edge or covered(segs_on(o, members, floors), a, b) >= (b - a) / 2:
                        z0 = top - 0.4
                    else:
                        continue
                    if o == "v":
                        S.box(g, "Frame_Concrete", pos - h, pos + h, a + h, b - h, z0, top)
                    else:
                        S.box(g, "Frame_Concrete", a + h, b - h, pos - h, pos + h, z0, top)
                    beams += 1
    print("frame grid x:", [round(p, 2) for p, _ in sorted(grid["v"])], "y:", [round(p, 2) for p, _ in sorted(grid["h"])])
    print(f"frame: {len(cols)} columns, {beams} beams")
    for x, y in sorted(cols):
        print(f"  column x {x:.2f} y {y:.2f}")


# --------------------------------------------------------------------------- blender

# Each material: fallback colour (RGBA), roughness, metallic, and the Twinmotion
# library material that replaces it on import with substitution on (GUID, tint
# 0-255, extra parameters). GUIDs are from the substitution lists Twinmotion
# ships in Contents/UE/Twinmotion/Content/Addin; names are in the comments.
MATERIALS = {
    "Facade_Plaster": ((0.80, 0.76, 0.70, 1), 0.85, 0, "583c8f2d-ad2f-4812-87fc-3fa3d727b806", (214, 205, 190), ()),  # Cladding Stucco White
    "Fence_Plaster": ((0.80, 0.76, 0.70, 1), 0.85, 0, "583c8f2d-ad2f-4812-87fc-3fa3d727b806", (214, 205, 190), ()),
    "Canopy_White": ((0.93, 0.92, 0.90, 1), 0.8, 0, "583c8f2d-ad2f-4812-87fc-3fa3d727b806", (240, 238, 233), ()),
    "Facade_Travertine": ((0.83, 0.74, 0.60, 1), 0.7, 0, "db65077e-a12f-4a87-bb93-f213e108209f", None, ()),  # Stone Sandstone Ashlar Light
    "Plinth_Basalt": ((0.17, 0.17, 0.18, 1), 0.8, 0, "c4dba457-17dd-4556-83a7-0a3ce201986b", (70, 70, 72), ()),  # Slate
    "Wall_Interior_Plaster": ((0.92, 0.91, 0.89, 1), 0.9, 0, "8956f5ed-c0aa-4bc3-9b4e-2f70510fb76d", (240, 238, 233), ()),  # WallPaint
    "Ceiling_Paint": ((0.95, 0.95, 0.94, 1), 0.9, 0, "8956f5ed-c0aa-4bc3-9b4e-2f70510fb76d", (248, 247, 244), ()),
    "Concrete": ((0.62, 0.62, 0.60, 1), 0.9, 0, "f9b4fd1a-8061-4a0e-abd0-e9902b3a7c2b", None, ()),  # Concrete
    "Roof_Gravel": ((0.45, 0.44, 0.42, 1), 0.95, 0, "f5543615-2316-43c4-b053-386705afdaab", None, ()),  # Pea Gravel
    "Gravel": ((0.55, 0.53, 0.50, 1), 0.95, 0, "f5543615-2316-43c4-b053-386705afdaab", None, ()),
    "Window_Frame": ((0.08, 0.08, 0.09, 1), 0.35, 0.6, "6dacb5a0-f0e0-453f-822d-a66ddb7c608e", (45, 46, 48), ()),  # Metal Aluminum Anodized
    "Railing_Steel": ((0.10, 0.10, 0.11, 1), 0.35, 0.6, "6dacb5a0-f0e0-453f-822d-a66ddb7c608e", (45, 46, 48), ()),
    "Metal_Dark": ((0.07, 0.07, 0.08, 1), 0.4, 0.6, "6dacb5a0-f0e0-453f-822d-a66ddb7c608e", (40, 40, 42), ()),
    "Glass": ((0.75, 0.85, 0.90, 0.15), 0.02, 0, "c9a5cc52-ba0b-4444-a20c-0d48ba3a3b31", None, ()),  # Clear Glass
    "Door_Entrance": ((0.13, 0.11, 0.10, 1), 0.5, 0, "2dfd1be5-5582-403c-86b5-6cede73d9ea9", (90, 70, 55), ()),  # Wood Veneer 01
    "Door_Interior": ((0.86, 0.84, 0.80, 1), 0.6, 0, "2dfd1be5-5582-403c-86b5-6cede73d9ea9", (235, 225, 210), ()),
    "Door_Frame": ((0.86, 0.84, 0.80, 1), 0.6, 0, "2dfd1be5-5582-403c-86b5-6cede73d9ea9", (235, 225, 210), ()),
    "Wood_Oak": ((0.62, 0.48, 0.33, 1), 0.55, 0, "2dfd1be5-5582-403c-86b5-6cede73d9ea9", None, ()),
    "Floor_Laminate": ((0.58, 0.44, 0.30, 1), 0.5, 0, "56e2b7cb-1bca-4577-a41f-4182921841c0", None, ()),  # Wood Floor Light
    "Floor_Tile": ((0.78, 0.77, 0.74, 1), 0.35, 0, "57e1f555-82a3-4472-8092-fbfbc31f0603", (225, 222, 215), ()),  # Field Rectangle Tile
    "Bath_Wall_Tile": ((0.70, 0.70, 0.69, 1), 0.3, 0, "67fcad3d-3289-4582-954d-a658c0134124", None, ()),  # Tile Grey
    "Stair_Wood": ((0.50, 0.36, 0.23, 1), 0.5, 0, "34bd7e89-2db0-4a66-8483-51d49375ee61", None, ()),  # Wood Floor
    "Paving_Stone": ((0.55, 0.54, 0.52, 1), 0.85, 0, "6062dce5-56b6-4085-b139-d1698a4f3f01", None, ()),  # Concrete Tile
    "Hedge": ((0.12, 0.24, 0.10, 1), 0.95, 0, None, None, ()),
    "Clay_Tonir": ((0.58, 0.36, 0.24, 1), 0.9, 0, None, None, ()),
    "Pool_Shell": ((0.22, 0.56, 0.66, 1), 0.3, 0, None, None, ()),
    "Water": ((0.06, 0.38, 0.46, 0.85), 0.02, 0, None, None, ()),
    "Terrace_Stone": ((0.66, 0.64, 0.60, 1), 0.85, 0, "6062dce5-56b6-4085-b139-d1698a4f3f01", (215, 210, 200), ()),
    "Driveway_Pavers": ((0.50, 0.49, 0.47, 1), 0.9, 0, "97666620-021c-4c71-bdff-0cfaadebae7b", None, ()),  # Concrete Pavers Block Multi
    "Grass": ((0.25, 0.36, 0.17, 1), 0.95, 0, "05a52f06-88f6-4487-a93f-ed0ffee1baba", None, ()),  # Vegetation Grass
    "Fabric_Sofa": ((0.62, 0.59, 0.54, 1), 0.95, 0, "1f3eb311-3d6a-42fc-906c-6a1c4ecf3454", (175, 168, 155), ()),  # Fabric Linen
    "Fabric_Bedding": ((0.93, 0.92, 0.89, 1), 0.95, 0, "1f3eb311-3d6a-42fc-906c-6a1c4ecf3454", (240, 238, 232), ()),
    "Fabric_Accent": ((0.42, 0.47, 0.42, 1), 0.95, 0, "1f3eb311-3d6a-42fc-906c-6a1c4ecf3454", (110, 125, 110), ()),
    "Lamp_Shade": ((0.95, 0.93, 0.88, 1), 0.9, 0, "1f3eb311-3d6a-42fc-906c-6a1c4ecf3454", (245, 240, 228), ()),
    "Rug_Wool": ((0.78, 0.75, 0.70, 1), 1.0, 0, "239c760d-03ca-4534-8242-40234ff9287d", (200, 195, 185), ()),  # Long pile carpet 01
    "Curtain_Sheer": ((0.96, 0.95, 0.93, 0.6), 0.9, 0, "89d49384-06a5-42fc-82e0-775aefc7064e", (245, 243, 238), ()),  # Muslin
    "Kitchen_Front": ((0.24, 0.25, 0.26, 1), 0.6, 0, "8956f5ed-c0aa-4bc3-9b4e-2f70510fb76d", (60, 62, 64), ()),
    "Countertop_Marble": ((0.92, 0.91, 0.90, 1), 0.15, 0, "07454bf0-2066-45ee-adc1-2814e496aea5", None, ()),  # Carrera Marble
    "Sanitary_Ceramic": ((0.97, 0.97, 0.97, 1), 0.08, 0, "3ecb0143-568a-4715-81e7-352bb8b83eed", (250, 250, 250), ()),  # Ceramic
    "Chrome": ((0.85, 0.85, 0.85, 1), 0.1, 1, "cac63920-4338-47c7-a6bd-6c3c300778c8", None, ()),  # Metal Silver
    "Mirror": ((0.90, 0.90, 0.90, 1), 0.0, 1, "2ef526f2-288c-482e-97cf-7f49a276a42e", None, ()),  # Mirror 01
    "Appliance_White": ((0.92, 0.92, 0.92, 1), 0.3, 0.2, "56a75c88-4b0b-4804-a2a6-a748a4bdbda6", None, ()),  # Metal Steel Textured White
    "Black_Glass": ((0.02, 0.02, 0.02, 1), 0.05, 0, None, None, ()),
    "Light_Emissive": ((1.0, 0.92, 0.80, 1), 0.5, 0, "4a4aca1b-7f59-4750-9775-50e49753ecf4", (255, 228, 196), ("[Glow 30]",)),  # Neon 01
    # prints on the walls: flat colour fields, no library material
    "Art_Canvas": ((0.93, 0.91, 0.86, 1), 0.9, 0, None, None, ()),
    "Art_Ochre": ((0.80, 0.58, 0.28, 1), 0.85, 0, None, None, ()),
    "Art_Terracotta": ((0.66, 0.33, 0.22, 1), 0.85, 0, None, None, ()),
    "Art_Sage": ((0.55, 0.62, 0.50, 1), 0.85, 0, None, None, ()),
    "Art_Indigo": ((0.20, 0.25, 0.38, 1), 0.85, 0, None, None, ()),
    # the schematic structural frame (columns and beams), shown on demand
    "Frame_Concrete": ((0.60, 0.60, 0.58, 1), 0.9, 0, "f9b4fd1a-8061-4a0e-abd0-e9902b3a7c2b", None, ()),  # Concrete
}


def material(name):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    col, rough, metal = MATERIALS[name][:3]
    bsdf.inputs["Base Color"].default_value = col
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if col[3] < 1:
        bsdf.inputs["Alpha"].default_value = col[3]
        bsdf.inputs["Transmission Weight"].default_value = 1.0 if name == "Glass" else 0.0
        m.surface_render_method = "BLENDED"
    if name == "Light_Emissive":
        bsdf.inputs["Emission Color"].default_value = col
        bsdf.inputs["Emission Strength"].default_value = 8.0
    m.diffuse_color = col
    return m


def write_substitution_table():
    """Twinmotion substitution table: our material names -> library materials."""
    import csv
    path = os.path.join(HERE, "Home_14x13_Substitution.csv")
    width = 32
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["#version=3"] + [""] * (width - 1))
        w.writerow(["#Home 14x13 - substitution table for home.glb / home.fbx"] + [""] * (width - 1))
        w.writerow(["#Row ID", "Row Name", "Substitution Type", "Filter", "Condition", "Value", "TM Library GUID",
                    "Instance Type", "Parameter Overrides >>>"] + [""] * (width - 9))
        for i, (name, (_, _, _, guid, tint, extra)) in enumerate(MATERIALS.items(), 1):
            if not guid:
                continue
            params = ([f"[TintColor {tint[0]} {tint[1]} {tint[2]}]"] if tint else []) + list(extra)
            row = [f"{i:02d}", name, "Material", "Name", "Equals", name, guid.upper(), "Copy"] + params
            w.writerow(row + [""] * (width - len(row)))
    return path


# The house is centred on the origin, ground at z = 0: Twinmotion places the
# import at the scene origin and orbits around it by default.
CENTER = Vector((-L / 2, -W / 2, 0))


def write_mesh(name, boxes, mat, parent):
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    for x0, x1, y0, y1, z0, z1 in boxes:
        v = [bm.verts.new(p) for p in (
            (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
            (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))]
        for vert in v:
            vert.co += CENTER
        for idx in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            face = bm.faces.new([v[i] for i in idx])
            face.normal_update()
            n = face.normal
            ax = max(range(3), key=lambda k: abs(n[k]))
            u_ax, v_ax = [k for k in range(3) if k != ax]
            if ax == 2:
                u_ax, v_ax = 0, 1
            for loop in face.loops:
                co = loop.vert.co
                loop[uv].uv = (co[u_ax], co[v_ax])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(material(mat))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent
    width, segments = BEVEL.get(name.split("_")[0], (0, 0))
    if width:  # rounded edges: nothing real has razor-sharp box corners
        bev = ob.modifiers.new("Bevel", "BEVEL")
        bev.width, bev.segments, bev.limit_method, bev.use_clamp_overlap = width, segments, "NONE", True
    return ob


# Edge rounding by mesh group prefix: (width m, segments)
BEVEL = {"Soft": (0.03, 3), "Furniture": (0.006, 2), "Kitchen": (0.004, 2), "Bath": (0.004, 2), "Doors": (0.003, 1)}


def plan_to_blender(x, y, z):
    return Vector((x, W - y, z)) + CENTER


def place_assets(assets, root):
    """Poly Haven models: each imported once, then placed as linked copies."""
    parent = bpy.data.objects.new("Furniture_Models", None)
    bpy.context.scene.collection.objects.link(parent)
    parent.parent = root
    meshes = {}
    for name, x, y, z, deg in assets:
        if name not in meshes:
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=os.path.join(HERE, "assets", "polyhaven", name, f"{name}_1k.gltf"))
            new = [o for o in bpy.data.objects if o not in before]
            names = [o.name for o in new]  # joining removes objects; look them up by name after
            parts = [o for o in new if o.type == "MESH"]
            for o in parts:  # bake each part's world transform into its mesh
                mw = o.matrix_world.copy()
                o.parent = None
                o.data.transform(mw)
                o.matrix_world = Matrix.Identity(4)
            with bpy.context.temp_override(active_object=parts[0], selected_editable_objects=parts):
                bpy.ops.object.join()
            meshes[name] = parts[0].data
            for n in names:  # the mesh stays; the imported objects go
                if n in bpy.data.objects:
                    bpy.data.objects.remove(bpy.data.objects[n])
        floor = 2 if z >= FFL[1] - 0.05 else 1
        ob = bpy.data.objects.new(f"Model_F{floor}_{name}", meshes[name])
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = parent
        ob.location = plan_to_blender(x, y, z)
        ob.rotation_euler = (0, 0, math.radians(deg))


def place_lights(lights, root):
    parent = bpy.data.objects.new("Light_Sources", None)
    bpy.context.scene.collection.objects.link(parent)
    parent.parent = root
    for i, (x, y, z, watts) in enumerate(lights):
        data = bpy.data.lights.new(f"Light_{i:02d}", "POINT")
        data.energy, data.color, data.shadow_soft_size = watts, (1.0, 0.86, 0.72), 0.15  # ~3000 K
        data.use_shadow = False  # Blender previews only; Twinmotion sets its own shadows
        ob = bpy.data.objects.new(f"Light_{i:02d}", data)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = parent
        ob.location = plan_to_blender(x, y, z)


def build_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ops = exterior_walls()
    wet_room_tiles(ops)
    slabs_and_roof()
    floors_finish()
    partitions()
    stair()
    structural_frame()
    house = {"L": L, "W": W, "wall": WALL, "plinth": PLINTH, "roof_top": ROOF_TOP, "hall_ceiling": CEIL[1],
             "openings": [(w["floor"], w["side"], w["start"], w["end"]) for w in WINDOWS]
             + [(f, "bottom", *HALL_FRONT) for f in (0, 1)]}
    assets, lights = furnish(S, (F0, F1), FFL, CEIL, house)

    root = bpy.data.objects.new("House_14x13", None)
    bpy.context.scene.collection.objects.link(root)
    groups = {}
    for (group, mat), boxes in sorted(S.parts.items()):
        if group not in groups:
            e = bpy.data.objects.new(group, None)
            bpy.context.scene.collection.objects.link(e)
            e.parent = root
            groups[group] = e
        write_mesh(f"{group}__{mat}", boxes, mat, groups[group])
    place_assets(assets, root)
    place_lights(lights, root)
    return root


def export(root):
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "home.blend"))
    bpy.ops.export_scene.fbx(
        filepath=os.path.join(HERE, "home.fbx"), object_types={"EMPTY", "MESH", "LIGHT"},
        apply_unit_scale=True, apply_scale_options="FBX_SCALE_UNITS", mesh_smooth_type="FACE",
        use_mesh_modifiers=True, path_mode="COPY", embed_textures=True,
    )
    bpy.ops.export_scene.gltf(filepath=os.path.join(HERE, "home.glb"), export_format="GLB",
                              export_apply=True, export_lights=True)
    write_substitution_table()


def render_previews():
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE"
    sc.render.resolution_x, sc.render.resolution_y = 1600, 1000
    sc.eevee.taa_render_samples = 32
    sc.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("Sky")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.55, 0.65, 0.80, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.8
    sc.world = world
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy = 3
    sun.rotation_euler = (math.radians(50), 0, math.radians(-35))
    sc.collection.objects.link(sun)
    ground = bpy.data.meshes.new("Ground")
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=80)
    bm.to_mesh(ground)
    g = bpy.data.objects.new("Ground", ground)
    g.location = (0, 0, -0.03)
    gm = bpy.data.materials.new("Grass")
    gm.diffuse_color = (0.25, 0.35, 0.18, 1)
    gm.use_nodes = True
    gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.25, 0.35, 0.18, 1)
    ground.materials.append(gm)
    sc.collection.objects.link(g)

    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    os.makedirs(os.path.join(HERE, "renders"), exist_ok=True)

    def shot(name, loc, target, lens=28, hide=()):
        loc, target = Vector(loc) + CENTER, Vector(target) + CENTER
        cam.location = loc
        d = target - loc
        cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
        cam.data.lens = lens
        for ob in bpy.data.objects:  # the structural frame is a diagram, never in a render
            ob.hide_render = any(ob.name.startswith(h) for h in hide + ("Frame",))
        sc.render.filepath = os.path.join(HERE, "renders", name)
        bpy.ops.render.render(write_still=True)

    c = (L / 2, W / 2, 3)
    shot("front.png", (-6, -20, 4.5), (L / 2 - 1, 0, 3.2))
    shot("back.png", (L + 12, W + 14, 9), c)
    shot("left.png", (-15, W / 2 - 9, 3.5), (0, W / 2, 3))
    shot("street.png", (17, -11, 2.3), (6, W / 2, 3.0), lens=22)
    roof = ("Structure__", "Lights", "Curtains")
    upper = roof + ("Walls_F2", "Doors_F2", "Floors_F2", "Railings_F2", "Furniture_F2", "Soft_F2", "Bath_F2", "Model_F2")
    # cutaways: plan views with the storeys above removed
    shot("cut_floor1.png", (L / 2, -4, 26), (L / 2, W / 2 + 0.5, 0), lens=30, hide=upper + ("Windows", "Walls_Exterior", "Facade", "Site"))
    shot("cut_floor2.png", (L / 2, -4, 29), (L / 2, W / 2 + 0.5, 3), lens=30, hide=roof + ("Windows", "Site"))
    shot("hall_inside.png", (7.2, 6.4, 1.7), (1.5, 0.3, 3.2), lens=16)
    # interiors; camera coordinates here are Blender's (Y = W - plan y)
    shot("living.png", (0.9, 6.4, 1.6), (7.5, 1.5, 1.2), lens=18)
    shot("kitchen.png", (6.8, 8.1, 1.65), (0.5, 9.0, 1.1), lens=18)
    shot("master_bedroom.png", (4.9, 10.0, 4.95), (2.8, 7.5, 3.9), lens=16)


if __name__ == "__main__":
    root = build_scene()
    export(root)
    if "--no-render" not in sys.argv:
        render_previews()
    print("BUILD OK", sum(len(b) for b in S.parts.values()), "boxes,", len(S.parts), "meshes")
