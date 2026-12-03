import os
import json
import math
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageOps
import numpy as np

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG_PATH = os.path.join(BASE_DIR, 'assets', 'IMG_20240815_174224_298.jpeg')
SCRATCH_DIR = os.path.join(BASE_DIR, 'staging')
OUT_JS = os.path.join(BASE_DIR, 'portrait-data.js')

# Quality gate switch: set True only after intermediate previews are verified
WRITE_PROD = True

COLS = 220
ROWS = 92
W, H = 1024, 576
CW = W / COLS
CH = H / ROWS

# Region IDs (must match wallpaper.js)
R_HAIR = 1
R_FACE = 2
R_EYE_L = 3
R_EYE_R = 4
R_BINDI = 5
R_HAND = 6
R_BODY = 7


def point_in_poly(x, y, poly):
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def dist_to_poly_edges(x, y, poly):
    min_d = 1e9
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        if l2 < 1e-9:
            d = math.hypot(x - x1, y - y1)
        else:
            t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / l2))
            d = math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))
        if d < min_d:
            min_d = d
    return min_d


# Tight foreground silhouette in 1024x576 space for y:295..1185 crop (x_off=561, new_w=463)
SUBJECT_SILHOUETTE = [
    (726, 48), (754, 32), (786, 29), (818, 38), (842, 62), (854, 96), (852, 118),
    (858, 134), (860, 152), (858, 174), (853, 194), (848, 212), (841, 226), (856, 232),
    (904, 244), (944, 272), (972, 316), (996, 368), (1010, 424), (1008, 480), (1006, 576),
    (561, 576), (561, 355), (578, 314), (606, 276), (636, 244), (668, 234), (714, 232),
    (702, 224), (700, 186), (696, 150), (692, 112), (698, 76)
]

# Facial region polygon (forehead hairline, eyes, nose, cheeks, smile, chin, left ear)
FACE_POLY = [
    (724, 84), (758, 60), (794, 56), (828, 68), (850, 98),
    (860, 132), (862, 154), (860, 178), (855, 198), (850, 216), (840, 232),
    (814, 242), (786, 242), (758, 234), (734, 212),
    (718, 188), (704, 172), (702, 148), (712, 120)
]

# Folded hands in lap
HAND_POLY = [
    (564, 535), (594, 498), (645, 502), (682, 494), (725, 512),
    (772, 542), (795, 576), (564, 576)
]

# Body polygons (shawl, shoulders, embroidered kurta)
LEFT_SHOULDER_POLY = [
    (550, 576), (550, 350), (570, 305), (598, 268), (630, 238),
    (664, 228), (734, 230), (734, 576)
]

RIGHT_SHOULDER_POLY = [
    (832, 230), (862, 230), (910, 240), (950, 268), (978, 314),
    (1004, 368), (1018, 424), (1018, 576), (832, 576)
]

CHEST_POLY = [
    (714, 232), (850, 232), (850, 576), (714, 576)
]

# Eye definitions (almond apertures) in 1024x576 space aligned to head tilt (-0.22 / -0.26 rad)
EYE_L = {'cx': 756.5, 'cy': 142.5, 'rx': 19.5, 'ry': 8.6, 'tilt': -0.22}
EYE_R = {'cx': 825.0, 'cy': 129.0, 'rx': 19.0, 'ry': 8.6, 'tilt': -0.26}

BINDI = {'cx': 790.0, 'cy': 121.0, 'rx': 3.5, 'ry': 3.5}
FACE_CENTER_PX = (790.0, 156.0)


def eye_local_coords(x, y, eye):
    dx = x - eye['cx']
    dy = y - eye['cy']
    ct, st = math.cos(eye['tilt']), math.sin(eye['tilt'])
    rx_p = dx * ct + dy * st
    ry_p = -dx * st + dy * ct
    u = rx_p / eye['rx']
    v = ry_p / eye['ry']
    if abs(u) >= 1.0:
        return None
    max_v = (1.0 - u * u) ** 0.70
    if abs(v) <= max_v:
        return (u, v / (max_v + 1e-6), max_v)
    return None


def prepare_canvas(img_path):
    """Crop upper/mid body (y:295..1185) preserving 1:1 aspect ratio, place flush right on 1024x576 black canvas, and matte out background."""
    im = ImageOps.exif_transpose(Image.open(img_path)).convert('RGB')
    crop = im.crop((0, 295, 716, 1185))
    scale = H / 890.0
    new_w = int(round(716 * scale))
    resized = crop.resize((new_w, H), Image.Resampling.LANCZOS)

    canvas = Image.new('RGB', (W, H), (0, 0, 0))
    x_off = W - new_w
    canvas.paste(resized, (x_off, 0))

    mask = Image.new('L', (W, H), 0)
    ImageDraw.Draw(mask).polygon(SUBJECT_SILHOUETTE, fill=255)
    mask_blur = mask.filter(ImageFilter.GaussianBlur(radius=1.4))

    arr = np.array(canvas, dtype=np.float32)
    m = np.array(mask_blur, dtype=np.float32) / 255.0

    # Suppress neutral bright wall / red chair spill on outer 4px boundary without eroding warm skin
    edge_zone = (m > 0.01) & (m < 0.99)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    is_red_chair = (r > g + 45) & (r > b + 45)
    is_bright_wall = (r > 175) & (g > 175) & (b > 175) & (np.abs(r - b) < 22)
    m[edge_zone & (is_red_chair | is_bright_wall)] *= 0.12

    segmented = (arr * m[:, :, None]).clip(0, 255).astype(np.uint8)
    return Image.fromarray(segmented), m


def main():
    os.makedirs(SCRATCH_DIR, exist_ok=True)
    seg_img, fg_mask = prepare_canvas(IMG_PATH)
    seg_img.save(os.path.join(SCRATCH_DIR, 'segmented_preview.png'))

    img_l = seg_img.convert('L')
    smooth = img_l.filter(ImageFilter.GaussianBlur(radius=1.3))
    unsharp = img_l.filter(ImageFilter.UnsharpMask(radius=1.8, percent=125, threshold=2))

    raw_plain = np.array(img_l, dtype=float)
    raw_arr = np.array(unsharp, dtype=float)
    sm_arr = np.array(smooth, dtype=float)

    gray_vis = np.clip(0.55 * sm_arr + 0.45 * raw_arr, 0, 255).astype(np.uint8)
    Image.fromarray(gray_vis).save(os.path.join(SCRATCH_DIR, 'grayscale_preview.png'))

    RAMP = " .,:;-~=+*!?#%@08&$"
    cells = []
    mask_img = seg_img.copy()
    mdraw = ImageDraw.Draw(mask_img)

    prev = Image.new('RGB', (1280, 720), (0, 0, 0))
    pdraw = ImageDraw.Draw(prev)
    font = None
    for fpath in ['/System/Library/Fonts/Menlo.ttc', 'C:/Windows/Fonts/consola.ttf', 'C:/Windows/Fonts/cour.ttf']:
        if os.path.exists(fpath):
            try:
                font = ImageFont.truetype(fpath, int(720 / ROWS * 1.08))
                break
            except Exception:
                pass
    if font is None:
        font = ImageFont.load_default()
    sx_p, sy_p = 1280 / COLS, 720 / ROWS

    region_counts = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0}

    for r in range(ROWS):
        y0, y1 = int(r * CH), max(int(r * CH) + 1, int((r + 1) * CH))
        cy = (r + 0.5) * CH
        for c in range(COLS):
            x0, x1 = int(c * CW), max(int(c * CW) + 1, int((c + 1) * CW))
            cx = (c + 0.5) * CW

            if fg_mask[y0:y1, x0:x1].mean() < 0.15:
                continue

            val_sm = sm_arr[y0:y1, x0:x1].mean()
            val_raw = raw_arr[y0:y1, x0:x1].mean()
            val_plain = raw_plain[y0:y1, x0:x1].mean()
            val_p90 = np.percentile(raw_arr[y0:y1, x0:x1], 90)
            raw_v = 0.45 * val_sm + 0.38 * val_raw + 0.17 * val_p90

            el = eye_local_coords(cx, cy, EYE_L)
            er = eye_local_coords(cx, cy, EYE_R)
            bd = ((cx - BINDI['cx']) / BINDI['rx']) ** 2 + ((cy - BINDI['cy']) / BINDI['ry']) ** 2

            region = R_HAIR
            extra = {}

            if el is not None:
                region = R_EYE_L
                extra = {'u': round(el[0], 3), 'v': round(el[1], 3), 'mv': round(el[2], 3)}
            elif er is not None:
                region = R_EYE_R
                extra = {'u': round(er[0], 3), 'v': round(er[1], 3), 'mv': round(er[2], 3)}
            elif bd <= 1.0:
                region = R_BINDI
            elif point_in_poly(cx, cy, HAND_POLY):
                region = R_HAND
            elif point_in_poly(cx, cy, FACE_POLY):
                region = R_FACE
            elif point_in_poly(cx, cy, LEFT_SHOULDER_POLY) or point_in_poly(cx, cy, RIGHT_SHOULDER_POLY) or point_in_poly(cx, cy, CHEST_POLY):
                region = R_BODY
            else:
                region = R_HAIR

            # Region-specific tone shaping
            if region == R_HAIR:
                v = 28.0 + ((min(255.0, raw_v) / 255.0) ** 0.78) * 120.0 if raw_v > 6.0 else 0.0
                threshold = 8.0
            elif region in (R_EYE_L, R_EYE_R):
                u_e, v_e = extra['u'], extra['v']
                eye_photo = 0.80 * val_plain + 0.20 * val_sm
                d_iris = math.hypot((u_e + 0.05) / 0.42, (v_e + 0.04) / 0.94)
                t_iris = max(0.0, min(1.0, (d_iris - 0.76) / (1.04 - 0.76)))
                iris_mask = 1.0 - (t_iris * t_iris * (3.0 - 2.0 * t_iris))
                t_lash = max(0.0, min(1.0, (v_e - (-0.34)) / (-0.72 - (-0.34))))
                lash_top = t_lash * t_lash * (3.0 - 2.0 * t_lash)
                t_corner = max(0.0, min(1.0, (abs(u_e) - 0.78) / (1.0 - 0.78)))
                corner_fade = t_corner * t_corner * (3.0 - 2.0 * t_corner)

                sclera_v = max(165.0, min(215.0, eye_photo * 1.45)) * (1.0 - 0.55 * corner_fade)
                iris_v = min(24.0, max(5.0, eye_photo * 0.24))

                v = iris_v * iris_mask + sclera_v * (1.0 - iris_mask)
                v = v * (1.0 - 0.82 * lash_top) + 18.0 * (0.82 * lash_top)
                threshold = -1.0
            elif region == R_BINDI:
                v = min(255.0, max(0.0, (raw_v - 18.0) * 0.85))
                threshold = 24.0
            elif region == R_FACE:
                # Smooth teeth & smile region (x: 748..832, y: 180..216) to eliminate tooth-gap scramble
                if 748.0 <= cx <= 832.0 and 180.0 <= cy <= 216.0:
                    smile_v = 0.75 * val_sm + 0.25 * val_plain
                    if smile_v < 88.0:
                        v = 18.0 + (smile_v / 88.0) * 46.0
                    elif smile_v > 142.0:
                        v = min(244.0, 178.0 + ((smile_v - 142.0) / 85.0) * 66.0)
                    else:
                        v = 74.0 + ((smile_v - 88.0) / 54.0) * 76.0
                else:
                    # Crisp eyebrows/under-eye creases & nose wings/nostrils
                    if 728.0 <= cx <= 855.0 and 106.0 <= cy <= 162.0:
                        face_v = 0.72 * val_plain + 0.28 * val_sm
                    elif 766.0 <= cx <= 814.0 and 146.0 <= cy <= 178.0:
                        face_v = 0.60 * val_plain + 0.40 * val_sm
                    else:
                        face_v = raw_v
                    if face_v < 65.0:
                        v = 20.0 + (face_v / 65.0) * 44.0 if face_v > 6.0 else 0.0
                    else:
                        t = min(1.0, (face_v - 65.0) / 175.0)
                        v = 64.0 + (t ** 1.15) * 186.0
                # Separate viewer-left ear & earring from cheek width so face silhouette stays faithful
                if cx < 718.0 and 144.0 <= cy <= 192.0:
                    ear_w = min(1.0, (718.0 - cx) / 12.0)
                    v = v * (1.0 - 0.34 * ear_w)
                elif cx < 726.0 and 188.0 <= cy <= 234.0:
                    v = v * 0.72
                threshold = 10.0
            elif region == R_HAND:
                v = min(225.0, max(0.0, (raw_v - 8.0) * 1.05))
                threshold = 10.0
            else:
                if raw_v < 45.0:
                    v = 28.0 + (raw_v / 45.0) * 44.0
                else:
                    v = min(198.0, 72.0 + ((raw_v - 45.0) / 185.0) * 126.0)
                threshold = 10.0

            if v < threshold:
                continue

            hw = 0.0
            hs = 0
            hz = 0
            if region == R_HAIR:
                d_face = dist_to_poly_edges(cx, cy, FACE_POLY)
                w_dist = min(1.0, d_face / 65.0)
                hw = max(0.05, min(0.24, 0.05 + 0.19 * (w_dist ** 0.85)))

                if cy < 76:
                    hz = 0
                    hs = int((cx - 700) / 24) % 8
                elif cx <= 790:
                    hz = 1
                    hs = int((cx - 690) / 22) % 10
                else:
                    hz = 2
                    hs = (10 + int((cx - 790) / 22)) % 16

                outer_c = max(0, c - 2) if cx < 790 else min(COLS - 1, c + 2)
                ox0, ox1 = int(outer_c * CW), int((outer_c + 1) * CW)
                is_edge = 1 if fg_mask[y0:y1, ox0:ox1].mean() < 0.25 else 0
                extra['edge'] = is_edge

            idx = 0 if v < 10 else min(len(RAMP) - 1, max(1, int((v / 255.0) ** 0.90 * (len(RAMP) - 1))))
            lum = int(min(255, 0 if v < 10 else (50 + v * 0.82)))

            if region in (R_EYE_L, R_EYE_R):
                u_int = int(round(extra['u'] * 100))
                v_int = int(round(extra['v'] * 100))
            else:
                u_int = extra.get('edge', 0)
                v_int = 0

            cells.append([c, r, idx, lum, region, int(round(hw * 100)), hs, hz, u_int, v_int])
            region_counts[region] += 1

            if idx > 0:
                pdraw.text((c * sx_p, r * sy_p), RAMP[idx], fill=(lum, lum, lum), font=font)

            colors = {
                R_HAIR: (40, 140, 255),
                R_FACE: (255, 200, 80),
                R_EYE_L: (80, 255, 110),
                R_EYE_R: (80, 255, 110),
                R_BINDI: (255, 40, 80),
                R_HAND: (230, 110, 255),
                R_BODY: (170, 170, 170),
            }
            col_rgb = colors[region]
            if idx > 0 or region in (R_EYE_L, R_EYE_R):
                mdraw.rectangle([x0, y0, x0 + 3, y0 + 4], fill=col_rgb)

    prev.save(os.path.join(SCRATCH_DIR, 'ascii_preview_tuned.png'))
    mask_img.save(os.path.join(SCRATCH_DIR, 'mask_preview.png'))

    print('Total cells:', len(cells))
    print('Region breakdown:', region_counts)

    if WRITE_PROD:
        payload = {
            'cols': COLS,
            'rows': ROWS,
            'srcW': W,
            'srcH': H,
            'ramp': RAMP,
            'faceCenter': [FACE_CENTER_PX[0] / W, FACE_CENTER_PX[1] / H],
            'eyes': {
                'left': {'cx': EYE_L['cx'] / W, 'cy': EYE_L['cy'] / H, 'rx': EYE_L['rx'] / W, 'ry': EYE_L['ry'] / H},
                'right': {'cx': EYE_R['cx'] / W, 'cy': EYE_R['cy'] / H, 'rx': EYE_R['rx'] / W, 'ry': EYE_R['ry'] / H},
            },
            'cells': cells
        }
        with open(OUT_JS, 'w', encoding='utf-8') as f:
            f.write('// Auto-generated from portrait (220x92 grid)\n')
            f.write('window.PORTRAIT_DATA = ')
            json.dump(payload, f, separators=(',', ':'))
            f.write(';\n')
        print('Wrote', OUT_JS, 'size (KB):', round(os.path.getsize(OUT_JS) / 1024, 1))


if __name__ == '__main__':
    main()
