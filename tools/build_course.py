"""Build a Golf Shot Tracker course file from an OpenStreetMap GeoJSON export.

Usage: python3 -I build_course.py export.geojson out.json "Course name" [card_json]

card_json is either {"1": 95, "2": 142, ...} (one set of yardages) or
{"sets": [{"id": "white", "name": "White", "color": "#f8fafc",
           "yards": [97, 142, ...], "hcp": [9, 3, ...]}, ...]}
With tee sets, each set's tee point is placed inside an OpenStreetMap tee box
so that the tee -> green centre distance matches the card yardage as closely
as the box allows (the box nearest the hole line is preferred).

Each hole becomes a rendered, to-scale map image (tee at the bottom) plus
traced features in normalised image coordinates, an exact scale, and the
geographic transform (for future GPS use). Map data (c) OpenStreetMap
contributors, ODbL.
"""
import json, math, sys, uuid, base64, io, datetime
from PIL import Image, ImageDraw

SRC, OUT, NAME = sys.argv[1], sys.argv[2], sys.argv[3]
CARD = json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
SETS = CARD.get('sets') if isinstance(CARD, dict) else None
if SETS: CARD = {}
NS = uuid.UUID('6f1c2c8e-0000-4000-8000-00000000901f')
R = 6371008.8
PX_PER_M = 14.0          # rendered resolution
SS = 2                   # supersampling for anti-aliasing
MAX_PX = 3072

d = json.load(open(SRC))

def rings_of(g):
    if g['type'] == 'Polygon': return [g['coordinates']]
    if g['type'] == 'MultiPolygon': return g['coordinates']
    return []

polys = []   # (type, [outer, holes...]) in lon/lat
holes = {}
course_ring = []
for f in d['features']:
    p, g = f['properties'], f['geometry']
    t = p.get('golf')
    if p.get('leisure') == 'golf_course': course_ring += rings_of(g); continue
    if t == 'hole': holes[int(p['ref'])] = (g['coordinates'], p); continue
    if t in ('water_hazard', 'lateral_water_hazard') or p.get('natural') == 'water': t = 'water'
    if t in ('green', 'tee', 'fairway', 'bunker', 'water', 'rough'):
        for rr in rings_of(g): polys.append((t, rr))

lat0 = sum(c[0][1] for c, _ in holes.values()) / len(holes)
KX = math.radians(1) * R * math.cos(math.radians(lat0)); KY = math.radians(1) * R
def to_m(lon, lat, o): return ((lon - o[0]) * KX, (lat - o[1]) * KY)

def centroid(ring):  # area centroid; coordinates shifted to the first vertex to avoid float cancellation
    x0, y0 = ring[0]
    rel = [(x - x0, y - y0) for x, y in ring]
    a = cx = cy = 0
    for (x1, y1), (x2, y2) in zip(rel, rel[1:]):
        c = x1 * y2 - x2 * y1; a += c; cx += (x1 + x2) * c; cy += (y1 + y2) * c
    if abs(a) < 1e-20: return [sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)]
    return [x0 + cx / (3 * a), y0 + cy / (3 * a)]

def pip(q, pts):  # point in polygon (ray casting)
    x, y = q; inside = False
    for (x1, y1), (x2, y2) in zip(pts, pts[1:] + pts[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: inside = not inside
    return inside

def dist_m(a, b): return math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY)

def simplify(pts, eps):  # Douglas-Peucker on (x,y)
    if len(pts) < 4: return pts
    a, b = pts[0], pts[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]; L = math.hypot(dx, dy) or 1e-9
    idx, dm = 0, -1
    for i in range(1, len(pts) - 1):
        dd = abs(dy * pts[i][0] - dx * pts[i][1] + b[0] * a[1] - b[1] * a[0]) / L
        if dd > dm: idx, dm = i, dd
    if dm > eps: return simplify(pts[:idx + 1], eps)[:-1] + simplify(pts[idx:], eps)
    return [a, b]

COL = {'rough': (90, 143, 62), 'fairway': (127, 191, 77), 'tee': (159, 211, 106), 'green': (163, 226, 122),
       'bunker': (241, 227, 181), 'water': (59, 130, 196)}
EDGE = {'fairway': (106, 168, 60), 'tee': (255, 255, 255), 'green': (233, 255, 217), 'bunker': (205, 184, 121), 'water': (30, 95, 153)}
ORDER = ['fairway', 'tee', 'bunker', 'water', 'green']
now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')
course_id = str(uuid.uuid5(NS, 'course:' + NAME))
out_holes, out_imgs, report = [], [], []

for n in sorted(holes):
    line, props = holes[n]
    s, e = line[0], line[-1]
    tee_poly = min((r for t, r in polys if t == 'tee'), key=lambda r: dist_m(centroid(r[0]), s))
    green_poly = min((r for t, r in polys if t == 'green'), key=lambda r: dist_m(centroid(r[0]), e))
    gc = centroid(green_poly[0])
    # frame: origin at tee-line start, y axis toward the green centre
    o = s
    gx, gy = to_m(*gc, o)
    ang = math.atan2(gx, gy)          # rotation so green is straight "up"
    ca, sa = math.cos(ang), math.sin(ang)
    def rot(x, y): return (x * ca - y * sa, x * sa + y * ca)   # -> (right, forward)
    L = math.hypot(gx, gy)
    G = rot(gx, gy)
    # default tee point: centre of the back half of the tee box nearest the hole line (half farthest from green)
    tp = [rot(*to_m(*q, o)) for q in tee_poly[0][:-1]]
    fy = sorted(p[1] for p in tp); mid = (fy[0] + fy[-1]) / 2
    backpts = [p for p in tp if p[1] <= mid] or tp
    default_tee = (sum(p[0] for p in backpts) / len(backpts), (fy[0] + mid) / 2)
    set_tees, set_report = {}, []
    if SETS:
        cands = []
        for t, rr in polys:
            if t != 'tee': continue
            c = centroid(rr[0])
            if dist_m(c, s) > 70: continue
            pts = [rot(*to_m(*q, o)) for q in rr[0][:-1]]
            cx = sum(p[0] for p in pts) / len(pts); cy = sum(p[1] for p in pts) / len(pts)
            # must sit behind the green, roughly on the hole line (within 35 degrees)
            vx, vy = G[0] - cx, G[1] - cy
            if vy <= 0 or abs(math.degrees(math.atan2(vx, vy))) > 35: continue
            cands.append((rr is tee_poly, dist_m(c, s), pts, (cx, cy)))
        for st in SETS:
            want = st['yards'][n - 1] * 0.9144 if st.get('yards') and st['yards'][n - 1] else None
            best = None
            for main, dline, pts, (cx, cy) in cands:
                xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
                ax, ay = G[0] - cx, G[1] - cy; al = math.hypot(ax, ay); ux, uy = ax / al, ay / al
                for i in range(41):
                    for j in range(41):
                        q = (min(xs) + (max(xs) - min(xs)) * i / 40, min(ys) + (max(ys) - min(ys)) * j / 40)
                        if not pip(q, pts): continue
                        d = math.hypot(G[0] - q[0], G[1] - q[1])
                        lat = abs((q[0] - cx) * uy - (q[1] - cy) * ux)
                        err = abs(d - want) if want else (0 if main else 1e9)
                        score = err + 0.3 * lat + (0 if main else 3.0)   # prefer the main box by ~3 m
                        if best is None or score < best[0]: best = (score, q, err, main, d)
            if best is None: q, err, main, d = default_tee, None, True, math.hypot(G[0] - default_tee[0], G[1] - default_tee[1])
            else: _, q, err, main, d = best
            set_tees[st['id']] = q
            set_report.append(f"{st['name']}: card {st['yards'][n - 1] if st.get('yards') else '-'} yd, map {d / 0.9144:.0f} yd, {'main' if main else 'separate'} tee box")
    pts_all = [default_tee] + list(set_tees.values())
    back = 18.0 + max(0.0, -min(p[1] for p in pts_all))
    fwd = L + 22.0
    side = max(22.0, 0.33 * (L + 40), max(abs(p[0]) for p in pts_all) + 15)
    W, H = 2 * side, back + fwd
    k = min(PX_PER_M, MAX_PX / H)
    wpx, hpx = int(round(W * k)), int(round(H * k))
    def to_px(lon, lat):
        x, y = rot(*to_m(lon, lat, o))
        return ((x + side) * k, (fwd - y) * k)
    def to_norm(lon, lat):
        px, py = to_px(lon, lat); return {'x': px / wpx, 'y': py / hpx}
    nrm = lambda p: {'x': round((p[0] + side) * k / wpx, 5), 'y': round((fwd - p[1]) * k / hpx, 5)}
    tee_norm = nrm(set_tees[SETS[0]['id']]) if SETS else nrm(default_tee)
    tees_norm = {sid: nrm(p) for sid, p in set_tees.items()}
    # render
    img = Image.new('RGB', (wpx * SS, hpx * SS), COL['rough'])
    dr = ImageDraw.Draw(img)
    feats = []
    visible = lambda pts: any(-50 <= x <= wpx + 50 and -50 <= y <= hpx + 50 for x, y in pts)
    for t in ORDER:
        for tt, rr in polys:
            if tt != t: continue
            outer = [to_px(*q) for q in rr[0]]
            if not visible(outer): continue
            dr.polygon([(x * SS, y * SS) for x, y in outer], fill=COL[t], outline=EDGE.get(t), width=2 * SS)
            for hole_ring in rr[1:]:
                hp = [to_px(*q) for q in hole_ring]
                dr.polygon([(x * SS, y * SS) for x, y in hp], fill=COL['rough'])
            simp = simplify(outer, 0.25 * k)[:-1] if outer[0] == outer[-1] else simplify(outer, 0.25 * k)
            if len(simp) < 3: simp = outer[:-1]
            npts = [{'x': round(x / wpx, 5), 'y': round(y / hpx, 5)} for x, y in simp]
            if rr is green_poly: green_outline = npts; continue
            ftype = {'tee': 'teebox', 'green': 'green2'}.get(t, t)
            feats.append({'id': str(uuid.uuid5(NS, f'{n}:{t}:{rr[0][0]}')), 'type': ftype, 'pts': npts})
    # redraw fairway holes (greens inside fairway rings) were filled with rough; greens drawn last fix it
    img = img.resize((wpx, hpx), Image.LANCZOS)
    dr = ImageDraw.Draw(img)
    dr.text((8, hpx - 18), '(c) OpenStreetMap contributors', fill=(235, 245, 230))
    buf = io.BytesIO(); img.save(buf, 'PNG', optimize=True)
    ypp = 1 / k / 0.9144
    hole_id = str(uuid.uuid5(NS, f'{course_id}:hole:{n}')); img_id = str(uuid.uuid5(NS, f'{course_id}:img:{n}:' + ('v2' if SETS else 'v1')))
    gcn = to_norm(*gc)
    out_imgs.append({'id': img_id, 'courseId': course_id, 'holeId': hole_id, 'data': base64.b64encode(buf.getvalue()).decode(),
        'mime': 'image/png', 'width': wpx, 'height': hpx, 'source': 'OpenStreetMap (ODbL) render',
        'tee': tee_norm, **({'tees': tees_norm} if SETS else {}), 'green': {'center': gcn, 'outline': green_outline}, 'features': feats,
        'scale': {'yardsPerPx': ypp, 'yards': None, 'a': None, 'b': None, 'toScaleConfirmed': True, 'method': 'osm-geo', 'at': now},
        'geo': {'type': 'osm-local', 'originLonLat': o, 'rotationRad': ang, 'pxPerM': k, 'side_m': side, 'fwd_m': fwd, 'lat0': lat0},
        'createdAt': now, 'updatedAt': now})
    card = SETS[0]['yards'][n - 1] if SETS and SETS[0].get('yards') else CARD.get(str(n))
    hrec = {'id': hole_id, 'courseId': course_id, 'number': n, 'name': '', 'par': int(props.get('par', 3)),
        'distanceYds': card, 'imageId': img_id, 'createdAt': now, 'updatedAt': now}
    if SETS: hrec['tees'] = {st['id']: {'yards': st['yards'][n - 1] if st.get('yards') else None,
                                        'hcp': st['hcp'][n - 1] if st.get('hcp') else None} for st in SETS}
    out_holes.append(hrec)
    tee_to_green = math.hypot(gcn['x'] * wpx - tee_norm['x'] * wpx, gcn['y'] * hpx - tee_norm['y'] * hpx) * ypp
    if SETS: print(f'hole {n}: ' + '; '.join(set_report))
    report.append((n, round(tee_to_green), card, len([f for f in feats if f['type'] == 'bunker']), len([f for f in feats if f['type'] == 'water']), wpx, hpx))
    img.save(f'/tmp/osm/h{n}.png')

course = {'id': course_id, 'name': NAME, 'createdAt': now, 'updatedAt': now}
if SETS: course['teeSets'] = [{'id': st['id'], 'name': st['name'], 'color': st.get('color', '#ffffff')} for st in SETS]
json.dump({'format': 'golf-shot-tracker-course', 'schema': 1, 'exportedAt': now, 'course': course,
           'holes': out_holes, 'images': out_imgs, 'attribution': 'Map data (c) OpenStreetMap contributors, ODbL 1.0'}, open(OUT, 'w'))
for r in report: print('hole %d: tee(back half)->green centre %d yd, card %s, bunkers %d, water %d, %dx%d px' % r)
