"""
Конвертація Mazdaspeed3 / Mazda 3 MPS (OBJ з гри, експортер nfsu360) у GLB для застосунку:

  "C:/Program Files/Blender Foundation/Blender 3.6/blender.exe" -b --factory-startup ^
      --python tools/convert_mps.py -- "CarModel/MPS/MAZDASPEED3.obj" models/mps.glb [PAINT]

  PAINT — колір кузова за замовчуванням у hex (у застосунку його міняє панель "Тюнінг")

У GLB кладуться ВСІ варіанти тюнінгу; яку деталь показувати, застосунок вирішує за
"extras" вузла (у three.js — object.userData):
  kits — список обвісів через пробіл, з якими деталь видно: KIT00 (сток), KIT01..KIT04
         (бампери + пороги), KITW01..KITW04 (широкий кузов: кузов разом з бамперами і дверима)
  hood — капот: KIT00 (стоковий) або STYLE01..STYLE08
Деталі без цих полів видно завжди. Широкий кузов має ширші арки: колеса застосунок
виносить назовні на tuning.wideTrack (js/models.js).

Особливості моделі (вона з гри, тому все не так, як у Sketchfab-моделях):
  - в одному файлі ВСІ варіанти тюнінгу одночасно (бампери, пороги, капоти, широкий кузов),
    плюс морф-цілі автоскульпту (*_T0.._T7) і маркери-кубики (_EXHAUST_FX_1 тощо). Морфи й маркери викидаємо;
  - файлу .mtl нема — матеріали відновлюємо з назв: "ШЕЙДЕР_ТЕКСТУРА", напр. CHROME_MISC = хром з MAZDASPEED3_MISC.dds;
  - колесо одне (KIT00_FRONT_TIRE_A) і лежить у нулі — позиції коліс гра зберігає окремо.
    Ставимо 4 копії по центрах арок (знайдені за геометрією кузова, колісна база 2.66 м);
  - одиниці вже метри, перед = +X, ліво = +Y (після імпорту з up = Y).

На виході та сама ієрархія, що й у інших машинок:
    CarModel → Wheel_XX (поворот кермом, супорт) → Spin_XX (обертання: шина, диск, гальмівний диск)
             → Door_FL / Door_FR (петлі; двері + бокове скло + дзеркало) → Body
Осі: у Blender перед = -Y, верх = +Z → у glTF перед = +Z, ліво = +X, верх = +Y.
"""
import math
import os
import sys
import bpy
import bmesh
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, DST = argv[0], argv[1]
PAINT_HEX = argv[2] if len(argv) > 2 else '1b3a8c'   # темно-синій (Aurora Blue)
TEX_DIR = os.path.dirname(os.path.abspath(SRC))
TEX_PREFIX = 'MAZDASPEED3_'

# Колеса (у координатах OBJ: перед = +X, ліво = +Y). Центри арок знайдені за профілем кузова
AXLE_X = 1.33            # передня вісь +1.33, задня -1.33
WHEEL_OUTER_Y = 0.865    # зовнішня площина колеса (крило — 0.88)
WHEEL_Z = 0.17           # центр колеса: верх шини на ~3 см нижче краю арки (0.52)
BRAKE_INSET = 0.05       # гальмо всередині колеса (маркер _FRONT_BRAKE_1)

# ---------------------------------------------------------------------------
# 1. Імпорт і вибір деталей (усі обвіси й капоти, без морфів автоскульпту)
# ---------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=SRC, forward_axis='NEGATIVE_Z', up_axis='Y')
scene = bpy.context.scene
objs = {o.name: o for o in scene.objects if o.type == 'MESH'}
# Імпортер кладе поворот осей у трансформацію об'єкта — "запікаємо" його у вершини
for o in objs.values():
    o.data.transform(o.matrix_world)
    o.matrix_world = Matrix.Identity(4)

COMMON = [
    'BASE_A', 'KIT00_ROOF_A', 'KIT00_SPOILER_A', 'KIT00_EXHAUST_A', 'KIT00_INTERIORHI_A',
    'KIT00_LEFT_HEADLIGHT_A', 'KIT00_LEFT_HEADLIGHT_GLASS_A', 'KIT00_RIGHT_HEADLIGHT_A', 'KIT00_RIGHT_HEADLIGHT_GLASS_A',
    'KIT00_LEFT_BRAKELIGHT_A', 'KIT00_LEFT_BRAKELIGHT_GLASS_A', 'KIT00_RIGHT_BRAKELIGHT_A', 'KIT00_RIGHT_BRAKELIGHT_GLASS_A',
    'KIT00_FRONT_WINDOW_A', 'KIT00_REAR_WINDOW_A', 'KIT00_REAR_LEFT_WINDOW_A', 'KIT00_REAR_RIGHT_WINDOW_A',
    'KIT00_FRONT_BUMPER_BADGING_SET_A', 'KIT00_REAR_BUMPER_BADGING_SET_A',
]
DOOR_PARTS = {
    'FL': ['KIT00_FRONT_LEFT_WINDOW_A', 'KIT00_LEFT_SIDE_MIRROR_A'],
    'FR': ['KIT00_FRONT_RIGHT_WINDOW_A', 'KIT00_RIGHT_SIDE_MIRROR_A'],
}
KITS = ['KIT00', 'KIT01', 'KIT02', 'KIT03', 'KIT04', 'KITW01', 'KITW02', 'KITW03', 'KITW04']
NARROW = KITS[:5]                      # звичайний кузов KIT00 + свої бампери й пороги
HOODS = ['KIT00'] + [f'STYLE{i:02d}' for i in range(1, 9)]

VARIANT = {}   # деталь → ('kits' | 'hood', список варіантів, з якими її видно)
VARIANT['KIT00_BODY_A'] = ('kits', NARROW)
for k in NARROW:
    for part in ('FRONT_BUMPER', 'REAR_BUMPER', 'SKIRT'):
        VARIANT[f'{k}_{part}_A'] = ('kits', [k])
for side, key in (('LEFT', 'FL'), ('RIGHT', 'FR')):
    VARIANT[f'KIT00_DOOR_{side}_A'] = ('kits', NARROW)
    DOOR_PARTS[key].append(f'KIT00_DOOR_{side}_A')      # першою — по ній шукаємо петлю
for w in KITS[5:]:
    VARIANT[f'{w}_BODY_A'] = ('kits', [w])
    for side, key in (('LEFT', 'FL'), ('RIGHT', 'FR')):
        VARIANT[f'{w}_DOOR_{side}_A'] = ('kits', [w])
        DOOR_PARTS[key].append(f'{w}_DOOR_{side}_A')
for h in HOODS:
    VARIANT['KIT00_HOOD_A' if h == 'KIT00' else f'{h}_HOOD_A'] = ('hood', [h])
keep = set(COMMON + list(VARIANT) + DOOR_PARTS['FL'] + DOOR_PARTS['FR'])
WHEEL_SRC = {'tire': 'KIT00_FRONT_TIRE_A', 'front_brake': 'KIT00_FRONT_BRAKE_A', 'rear_brake': 'KIT00_REAR_BRAKE_A'}
missing = keep - set(objs)
assert not missing, f'нема деталей: {missing}'

for name, o in list(objs.items()):
    if name not in keep and name not in WHEEL_SRC.values():
        bpy.data.objects.remove(o, do_unlink=True)
objs = {o.name: o for o in scene.objects if o.type == 'MESH'}
for name, (field, values) in VARIANT.items():
    objs[name][field] = ' '.join(values)   # custom property → glTF extras → userData
print(f'{len(objs)} objects')

# ---------------------------------------------------------------------------
# 2. Матеріали: назва = ШЕЙДЕР_ТЕКСТУРА
# ---------------------------------------------------------------------------
def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

PAINT = tuple(srgb_to_linear(int(PAINT_HEX[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1.0,)

# Текстура за другою частиною назви матеріалу
TEXTURES = {
    'MISC': 'MISC', 'TIRE': 'TIRE', 'INTERIOR': 'INTERIOR', 'BADGING': 'BADGING',
    'KIT00_HEADLIGHT_ON': 'KIT00_HEADLIGHT_ON', 'HEADLIGHT_LEFT': 'KIT00_HEADLIGHT_ON', 'HEADLIGHT_RIGHT': 'KIT00_HEADLIGHT_ON',
    'BRAKELIGHT_RIGHT': 'KIT00_BRAKELIGHT_OFF', 'BRAKELIGHT_LEFT': 'KIT00_BRAKELIGHT_OFF', 'BRAKELIGHT_CENTRE': 'KIT00_BRAKELIGHT_OFF',
}

# Шейдер → (вихідна назва, колір, metallic, roughness, чи брати текстуру, alpha)
GLASS = (0.02, 0.02, 0.02, 1.0)
SHADERS = {
    'CARSKIN': ('paint', PAINT, 0.5, 0.25, False, 1.0),
    'DECAL': ('badge', (1, 1, 1, 1), 0.6, 0.3, True, 'CLIP'),
    'DULLPLASTIC': ('plastic', (0.03, 0.03, 0.03, 1), 0.0, 0.7, True, 1.0),
    'CHROME': ('chrome', (0.9, 0.9, 0.9, 1), 1.0, 0.12, True, 1.0),
    'MOLDINGS': ('molding', (0.02, 0.02, 0.02, 1), 0.0, 0.45, True, 1.0),
    'MAGSILVER': ('rim', (0.85, 0.85, 0.85, 1), 0.8, 0.3, True, 1.0),
    'RUBBER': ('rubber', (0.015, 0.015, 0.015, 1), 0.0, 0.9, False, 1.0),
    'PLAINNOTHING': ('black', (0.005, 0.005, 0.005, 1), 0.0, 0.9, False, 1.0),
    'WINDOWMASK': ('black', (0.005, 0.005, 0.005, 1), 0.0, 0.9, False, 1.0),
    'BOTTOM': ('black', (0.005, 0.005, 0.005, 1), 0.0, 0.9, False, 1.0),
    'WINDSHIELD': ('window', GLASS, 0.0, 0.05, False, 0.5),
    'HEADLIGHTGLASS': ('head_glass', (0.9, 0.9, 0.9, 1), 0.0, 0.05, False, 0.15),
    'HEADLIGHTREFLECTOR': ('head_reflector', (1, 1, 1, 1), 1.0, 0.2, True, 1.0),
    'BRAKELIGHT': ('tail_lamp', (1, 1, 1, 1), 0.0, 0.3, True, 1.0),
    'BRAKELIGHTGLASS': ('tail_glass', (0.9, 0.9, 0.9, 1), 0.0, 0.05, False, 0.15),
    'BRAKEDISC': ('brake_disc', (0.35, 0.35, 0.35, 1), 0.8, 0.4, False, 1.0),
    'CALIPER': ('caliper_red', (0.55, 0.02, 0.02, 1), 0.2, 0.35, False, 1.0),
    'GRILL': ('grill', (0.02, 0.02, 0.02, 1), 0.5, 0.5, False, 1.0),
    'CARBONFIBER': ('carbon', (0.015, 0.015, 0.015, 1), 0.3, 0.3, False, 1.0),
    'ALUMINUM': ('aluminum', (0.6, 0.6, 0.6, 1), 1.0, 0.35, False, 1.0),
    'RAD': ('aluminum', (0.6, 0.6, 0.6, 1), 1.0, 0.35, False, 1.0),
    'INTERIOR': ('interior', (1, 1, 1, 1), 0.0, 0.8, True, 1.0),
}
DROP_SHADERS = {'DOORLINE', 'DEFAULT', 'DRIVER'}   # лінії щілин без текстури, маркери, водій


def load_tex(key):
    path = os.path.join(TEX_DIR, f'{TEX_PREFIX}{key}.dds')
    img = bpy.data.images.load(path, check_existing=True)
    img.name = key.lower()
    return img


made = {}
def make_material(src_name):
    shader, _, suffix = src_name.partition('_')
    out_name, color, metal, rough, use_tex, alpha = SHADERS[shader]
    tex_key = TEXTURES.get(suffix) if use_tex else None
    # Фари в передньому бампері (протитуманки) — окремий матеріал, щоб не плутати з основними фарами
    if src_name.startswith('HEADLIGHTGLASS_KIT00') or src_name == 'CHROME_KIT00_HEADLIGHT_ON':
        out_name = 'fog_' + out_name
    key = (out_name, tex_key)
    if key in made:
        return made[key]
    m = bpy.data.materials.new(out_name if not tex_key or out_name in ('interior', 'badge') else f'{out_name}_{tex_key.lower()}')
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Metallic'].default_value = metal
    bsdf.inputs['Roughness'].default_value = rough
    if tex_key:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = load_tex(tex_key)
        nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        if alpha == 'CLIP':
            nt.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    if alpha == 'CLIP':
        m.blend_method = 'CLIP'
        m.alpha_threshold = 0.5
    elif alpha < 1:
        bsdf.inputs['Alpha'].default_value = alpha
        m.blend_method = 'BLEND'
    made[key] = m
    return m


for o in objs.values():
    me = o.data
    drop = [i for i, mt in enumerate(me.materials) if mt and mt.name.partition('_')[0] in DROP_SHADERS]
    if drop:
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in drop], context='FACES')
        bm.to_mesh(me)
        bm.free()
    for i, mt in enumerate(me.materials):
        if mt and mt.name.partition('_')[0] not in DROP_SHADERS:
            me.materials[i] = make_material(mt.name)

# ---------------------------------------------------------------------------
# 2б. Обшивка дверей — частина меша салону. Вирізаємо грані салону, що лежать біля дверей
#     (по довжині — у межах дверей, ззовні від DOOR_CARD_Y, нижче вікна) — вони відчиняються з дверима
# ---------------------------------------------------------------------------
DOOR_CARD_Y = 0.62          # сама обшивка — площина на |y| ~0.70 (з динаміком і ручкою), салон доходить до 0.77
DOOR_CARD_X = (-0.40, 0.86)  # уздовж машини: межі дверей
DOOR_CARD_Z = 1.0            # вище — стійки й дах


def split_faces(src, name, pred):
    """Переносить грані src, для яких pred(face) == True, в новий об'єкт name"""
    dst = src.copy()
    dst.data = src.data.copy()
    dst.name = name
    for k in list(dst.keys()):
        del dst[k]
    scene.collection.objects.link(dst)
    for ob, keep_sel in ((dst, True), (src, False)):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if pred(f) != keep_sel], context='FACES')
        bm.to_mesh(ob.data)
        bm.free()
    return dst


interior = objs['KIT00_INTERIORHI_A']
for key, sgn in (('FL', 1), ('FR', -1)):
    def is_card(f, sgn=sgn):
        c = f.calc_center_median()   # за центром: великі грані обшивки виходять кутами за межі
        return sgn * c.y >= DOOR_CARD_Y and DOOR_CARD_X[0] <= c.x <= DOOR_CARD_X[1] and c.z <= DOOR_CARD_Z
    card = split_faces(interior, f'DoorCard_{key}', is_card)
    print(f'DOORCARD {key}: {len(card.data.polygons)} faces')
    DOOR_PARTS[key].append(card.name)

# Зовнішні ручки дверей (і накладки під ними) — частина кузова; у кожного обвісу кузов свій,
# тому ручку вирізаємо з кожного й лишаємо їй той самий список kits
HANDLE_X = (-0.31, 0.80)   # у межах дверей, без краю крила й стійки
HANDLE_Y = 0.8             # на зовнішній поверхні
HANDLE_Z = (0.2, 1.0)
for body_name in [n for n, (field, _) in VARIANT.items() if n.endswith('_BODY_A')]:
    body = objs[body_name]
    for key, sgn in (('FL', 1), ('FR', -1)):
        def is_handle(f, sgn=sgn):
            c = f.calc_center_median()
            return (HANDLE_X[0] < c.x < HANDLE_X[1] and sgn * c.y > HANDLE_Y
                    and HANDLE_Z[0] < c.z < HANDLE_Z[1])
        h = split_faces(body, f'Handle_{key}_{body_name}', is_handle)
        h['kits'] = body['kits']
        print(f'HANDLE {key} {body_name}: {len(h.data.polygons)} faces')
        DOOR_PARTS[key].append(h.name)

# ---------------------------------------------------------------------------
# 3. Колеса: 4 копії шини і гальм. Ліві — дзеркальні (щоб супорт лишився з того ж боку осі)
# ---------------------------------------------------------------------------
def copy_obj(src, name, matrix, mirror):
    o = src.copy()
    o.data = src.data.copy()
    o.name = name
    scene.collection.objects.link(o)
    if mirror:
        o.data.transform(Matrix.Scale(-1, 4, Vector((0, 1, 0))))
        o.data.flip_normals()
    o.data.transform(matrix)
    return o


wheels = {}
for key in ('FL', 'FR', 'RL', 'RR'):
    x = AXLE_X if key[0] == 'F' else -AXLE_X
    left = key[1] == 'L'
    sgn = 1 if left else -1
    # Шина в нулі: обід на y = 0, тильний бік на y = +0.22 → підходить правому боку як є
    tire = copy_obj(objs[WHEEL_SRC['tire']], f'Tire_{key}', Matrix.Translation((x, sgn * WHEEL_OUTER_Y, WHEEL_Z)), left)
    brake_src = objs[WHEEL_SRC['front_brake' if key[0] == 'F' else 'rear_brake']]
    brake = copy_obj(brake_src, f'Brake_{key}',
                     Matrix.Translation((x, sgn * (WHEEL_OUTER_Y - BRAKE_INSET), WHEEL_Z)), left)
    # Гальмо ділимо: диск крутиться, супорт лише повертається
    caliper = copy_obj(brake, f'Caliper_{key}', Matrix.Identity(4), False)
    for ob, keep_mat in ((brake, 'brake_disc'), (caliper, 'caliper_red')):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        idx = [i for i, mt in enumerate(ob.data.materials) if mt.name == keep_mat]
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index not in idx], context='FACES')
        bm.to_mesh(ob.data)
        bm.free()
    wheels[key] = {'spin': [tire, brake], 'static': [caliper], 'center': Vector((x, sgn * (WHEEL_OUTER_Y - 0.11), WHEEL_Z))}
for name in WHEEL_SRC.values():
    bpy.data.objects.remove(objs.pop(name), do_unlink=True)

# ---------------------------------------------------------------------------
# 4. Поворот (перед з +X у -Y) і низ шин на z = 0
# ---------------------------------------------------------------------------
meshes = [o for o in scene.objects if o.type == 'MESH']
R = Matrix.Rotation(math.radians(-90), 4, 'Z')        # (x, y) → (y, -x)
M = Matrix.Translation((0, 0, -(WHEEL_Z - 0.319))) @ R  # радіус шини 0.319
for o in meshes:
    o.data.transform(M)
    o.data.update()
for w in wheels.values():
    w['center'] = M @ w['center']
    print(f"WHEEL {[k for k, v in wheels.items() if v is w][0]} center=({w['center'].x:.3f},{w['center'].y:.3f},{w['center'].z:.3f})")


def world_bbox(objs_):
    pts = [o.matrix_world @ v.co for o in objs_ for v in o.data.vertices]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx

# ---------------------------------------------------------------------------
# 5. Ієрархія
# ---------------------------------------------------------------------------
def make_empty(name, location, parent=None):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    if parent:
        e.parent = parent
    e.matrix_world = Matrix.Translation(location)
    return e


def parent_keep(child, parent):
    mw = child.matrix_world.copy()
    child.parent = parent
    child.matrix_parent_inverse = Matrix.Identity(4)
    child.matrix_world = mw


root = bpy.data.objects.new('CarModel', None)
scene.collection.objects.link(root)
for key, w in sorted(wheels.items()):
    pivot = make_empty(f'Wheel_{key}', w['center'], parent=root)
    spin = make_empty(f'Spin_{key}', w['center'], parent=pivot)
    for o in w['spin']:
        parent_keep(o, spin)
    for o in w['static']:
        parent_keep(o, pivot)

# Двері (лише передні — задні в цій моделі частина кузова). Петля — передній край обшивки
# на висоті 0.45–0.95 м над землею (без дзеркала), зовнішній край по X
HINGE_Z = (0.6, 1.0)
for key, names in DOOR_PARTS.items():
    parts = [scene.objects[n] for n in names]
    panel = scene.objects[names[2]]   # стокова дверна панель (широкі — майже там само)
    sgn = 1 if key[1] == 'L' else -1
    vs = [v.co for v in panel.data.vertices]
    band = [v for v in vs if HINGE_Z[0] <= v.z <= HINGE_Z[1]]
    front_y = min(v.y for v in band)
    edge = [v for v in band if v.y < front_y + 0.06]
    hinge = Vector((max(sgn * v.x for v in edge) * sgn, front_y, sum(HINGE_Z) / 2))
    print(f'HINGE {key}: ({hinge.x:.3f}, {hinge.y:.3f}, {hinge.z:.3f})')
    door = make_empty(f'Door_{key}', hinge, parent=root)
    for o in parts:
        parent_keep(o, door)

body_grp = make_empty('Body', Vector((0, 0, 0)), parent=root)
for o in meshes:
    if o.parent is None:
        parent_keep(o, body_grp)

mn, mx = world_bbox(meshes)
print(f'BBOX x[{mn.x:.3f},{mx.x:.3f}] y[{mn.y:.3f},{mx.y:.3f}] z[{mn.z:.3f},{mx.z:.3f}]')
print('POLYS', sum(len(o.data.polygons) for o in meshes))
print('MATERIALS', sorted(m.name for m in bpy.data.materials if m.users))

# ---------------------------------------------------------------------------
# 6. Експорт
# ---------------------------------------------------------------------------
bpy.ops.export_scene.gltf(
    filepath=DST,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_cameras=False,
    export_lights=False,
    export_extras=True,            # kits / hood → userData
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=7,
)
print('EXPORTED', DST)
