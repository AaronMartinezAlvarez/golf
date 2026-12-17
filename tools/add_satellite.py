"""Add aligned satellite screenshots (and the surrounding course) to a course file.

Usage: python3 -I add_satellite.py course.json export.geojson align.json out.json

align.json: {"screenshots": [{"path": "...png", "toOsm": 3x3 matrix, "crop_bottom": 95,
             "masks": [[x0, y0, x1, y1], ...]}], "osm": {"LON0":..,"LAT0":..,"KX":..,"KY":..,"PPM":..}}
toOsm maps screenshot pixels to the OSM reference raster (metres * PPM, north up),
found by feature matching between screenshots and against the mapped ponds/greens/bunkers.

Each hole image keeps its size and geometry (so recorded shots stay where they are);
its picture becomes the satellite view where covered, the old OSM render elsewhere.
image.context gets a larger, lower-resolution picture of the surroundings, and
OpenStreetMap features around the hole are added (flagged ctx) so the drawn map
continues when you drag or zoom out.
"""
import json, math, sys, base64, io, uuid, datetime
import numpy as np, cv2

COURSE, GEO, ALIGN, OUT = sys.argv[1:5]
R = 6371008.8
NS = uuid.UUID('6f1c2c8e-0000-4000-8000-00000000901f')
CTX = (-1.0, -0.5, 2.0, 1.5)     # context rectangle in the hole image's normalised coords
CTX_PPM = 4.0                     # context resolution, px per metre
COL = {'rough': (90, 143, 62), 'fairway': (127, 191, 77), 'tee': (159, 211, 106), 'green': (163, 226, 122),
       'bunker': (241, 227, 181), 'water': (59, 130, 196)}
ORDER = ['fairway', 'tee', 'bunker', 'water', 'green']

course = json.load(open(COURSE)); geo = json.load(open(GEO)); al = json.load(open(ALIGN))
O = al['osm']
shots = []
for s in al['screenshots']:
    im = cv2.imread(s['path'], cv2.IMREAD_COLOR)
    valid = np.zeros(im.shape[:2], np.uint8); valid[:im.shape[0] - s.get('crop_bottom', 0), :] = 255
    for x0, y0, x1, y1 in s.get('masks', []): valid[y0:y1, x0:x1] = 0
    w = cv2.distanceTransform(valid, cv2.DIST_L2, 5).astype(np.float32)
    shots.append((im, w, np.linalg.inv(np.array(s['toOsm']))))

def rings_of(g):
    return [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates'] if g['type'] == 'MultiPolygon' else []
polys = []
for f in geo['features']:
    p, g = f['properties'], f['geometry']; t = p.get('golf')
    if t in ('water_hazard', 'lateral_water_hazard') or p.get('natural') == 'water': t = 'water'
    if t in ('green', 'tee', 'fairway', 'bunker', 'water'):
        for rr in rings_of(g): polys.append((t, rr))

def frame(img):
    gq = img['geo']; o = gq['originLonLat']; ang = gq['rotationRad']; k = gq['pxPerM']
    ca, sa = math.cos(ang), math.sin(ang)
    KXg = math.radians(1) * R * math.cos(math.radians(gq['lat0'])); KY = math.radians(1) * R
    W, H = img['width'], img['height']
    def norm_to_lonlat(nx, ny):
        xr = nx * W / k - gq['side_m']; yr = gq['fwd_m'] - ny * H / k
        e = ca * xr + sa * yr; n = -sa * xr + ca * yr
        return o[0] + e / KXg, o[1] + n / KY
    def lonlat_to_norm(lon, lat):
        e = (lon - o[0]) * KXg; n = (lat - o[1]) * KY
        xr, yr = e * ca - n * sa, e * sa + n * ca
        return (xr + gq['side_m']) * k / W, (gq['fwd_m'] - yr) * k / H
    return norm_to_lonlat, lonlat_to_norm, k

def satellite(norm_to_lonlat, nx, ny):
    """nx, ny: arrays of normalised coords -> (rgb float image, weight)"""
    lon, lat = norm_to_lonlat(nx, ny)
    ox = ((lon - O['LON0']) * O['KX'] * O['PPM']); oy = ((O['LAT0'] - lat) * O['KY'] * O['PPM'])
    acc = np.zeros(nx.shape + (3,), np.float32); wsum = np.zeros(nx.shape, np.float32); wmax = np.zeros(nx.shape, np.float32)
    for im, wt, inv in shots:
        sx = (inv[0, 0] * ox + inv[0, 1] * oy + inv[0, 2]).astype(np.float32)
        sy = (inv[1, 0] * ox + inv[1, 1] * oy + inv[1, 2]).astype(np.float32)
        c = cv2.remap(im, sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT).astype(np.float32)
        w = cv2.remap(wt, sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        w = np.minimum(w, 60.0) ** 2           # feather the last 60 screenshot px at each edge
        acc += c * w[..., None]; wsum += w; wmax = np.maximum(wmax, w)
    rgb = acc / np.maximum(wsum, 1e-6)[..., None]
    return rgb, np.clip(np.sqrt(wmax) / 20.0, 0, 1)

def jpeg(bgr, q=82):
    ok, buf = cv2.imencode('.jpg', bgr, [cv2.IMWRITE_JPEG_QUALITY, q]); return base64.b64encode(buf.tobytes()).decode()

holes = {h['imageId']: h for h in course['holes']}
NOW = datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')
report = []
for img in course['images']:
    if 'geo' not in img: continue
    n = holes[img['id']]['number'] if img['id'] in holes else '?'
    norm_to_lonlat, lonlat_to_norm, k = frame(img)
    W, H = img['width'], img['height']
    # --- main picture: satellite over the old render
    base = cv2.imdecode(np.frombuffer(base64.b64decode(img['data']), np.uint8), cv2.IMREAD_COLOR).astype(np.float32)
    ny, nx = np.mgrid[0:H, 0:W].astype(np.float64); nx = (nx + 0.5) / W; ny = (ny + 0.5) / H
    rgb, a = satellite(norm_to_lonlat, nx, ny)
    out = np.clip(rgb * a[..., None] + base * (1 - a[..., None]), 0, 255).astype(np.uint8)
    cv2.putText(out, 'Imagery: Google (screenshots); map: OpenStreetMap', (8, H - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (235, 245, 230), 1, cv2.LINE_AA)
    cover = float((a > 0.5).mean())
    img['data'] = jpeg(out); img['mime'] = 'image/jpeg'
    img['source'] = 'Satellite screenshots aligned to OpenStreetMap' if cover > 0.5 else img.get('source')
    # --- context picture: OSM colours + satellite, lower resolution
    x0, y0, x1, y1 = CTX
    cw, ch = int((x1 - x0) * W / k * CTX_PPM), int((y1 - y0) * H / k * CTX_PPM)
    cy, cx = np.mgrid[0:ch, 0:cw].astype(np.float64)
    cnx = x0 + (cx + 0.5) / cw * (x1 - x0); cny = y0 + (cy + 0.5) / ch * (y1 - y0)
    ctx = np.zeros((ch, cw, 3), np.uint8); ctx[:] = COL['rough'][::-1]
    to_ctx = lambda lon, lat: ((lambda q: ((q[0] - x0) / (x1 - x0) * cw, (q[1] - y0) / (y1 - y0) * ch))(lonlat_to_norm(lon, lat)))
    for t in ORDER:
        for tt, rr in polys:
            if tt != t: continue
            pts = np.array([to_ctx(*q) for q in rr[0]], np.float32)
            cv2.fillPoly(ctx, [np.round(pts * 4).astype(np.int32)], COL[t][::-1], cv2.LINE_AA, 2)
    srgb, sa_ = satellite(norm_to_lonlat, cnx, cny)
    ctxf = srgb * sa_[..., None] + ctx.astype(np.float32) * (1 - sa_[..., None])
    img['context'] = {'data': jpeg(ctxf.astype(np.uint8), 78), 'mime': 'image/jpeg', 'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1}
    # --- OSM features around the hole for the drawn map (not editable, flagged ctx)
    have = {f['id'] for f in img.get('features', [])}
    green_ids = set()
    added = 0
    for t, rr in polys:
        fid = str(uuid.uuid5(NS, f'{n}:{t}:{rr[0][0]}'))
        if fid in have: continue
        pts = [lonlat_to_norm(*q) for q in rr[0][:-1]]
        if not any(x0 <= p[0] <= x1 and y0 <= p[1] <= y1 for p in pts): continue
        # skip the hole's own green (already the green outline): its centre is inside that outline
        if t == 'green' and img.get('green', {}).get('outline'):
            gc = img['green'].get('center') or {}
            cxm = sum(p[0] for p in pts) / len(pts); cym = sum(p[1] for p in pts) / len(pts)
            if gc and abs(cxm - gc.get('x', 9)) < 0.05 and abs(cym - gc.get('y', 9)) < 0.03: continue
        step = max(1, len(pts) // 40)
        img.setdefault('features', []).append({'id': fid, 'type': {'tee': 'teebox', 'green': 'green2'}.get(t, t), 'ctx': True,
            'pts': [{'x': round(p[0], 5), 'y': round(p[1], 5)} for p in pts[::step]]})
        added += 1
    img['updatedAt'] = NOW
    report.append((n, round(cover * 100), added, len(img['data']) // 1024, len(img['context']['data']) // 1024))
json.dump(course, open(OUT, 'w'))
for r in sorted(report): print('hole %s: satellite covers %d%% of the hole picture, %d nearby shapes added, picture %d KB, context %d KB' % r)
