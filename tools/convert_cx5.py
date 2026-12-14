"""
Конвертація Mazda CX-5 (GLB зі Sketchfab) у GLB для нашого застосунку (запуск у Blender без інтерфейсу):

  "C:/Program Files/Blender Foundation/Blender 3.6/blender.exe" -b --factory-startup ^
      --python tools/convert_cx5.py -- "CarModel/Car2/mazda_cx-5.glb" models/car2.glb

Особливості цієї моделі:
  - довільні одиниці (довжина ~118.6) — масштабуємо до реальних 4.55 м;
  - перед машини дивиться в -X — повертаємо, щоб перед був -Y (як у convert_car.py);
  - ~860 тис. полігонів (самі колеса ~220 тис.) — сильно спрощуємо;
  - кожне колесо вже окреме: шина (Material__120), диск і ковпак (silver1),
    передні супорти — окремі об'єкти (поворот без обертання), задні злиті в один — лишаються на кузові.
    Колеса шукаємо не за назвами Object_N, а за матеріалом і формою.

На виході та сама ієрархія, що й у RX7:
    CarModel → Wheel_XX (поворот кермом) → Spin_XX (обертання) → шина, диск
Осі: у Blender перед = -Y, верх = +Z → у glTF перед = +Z, ліво = +X, верх = +Y.
"""
import math
import sys
import bpy
import bmesh
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, DST = argv[0], argv[1]

REAL_LENGTH_M = 4.55         # довжина Mazda CX-5, м
TYRE_MATERIAL = 'Material__120'
WHEEL_PART_MATERIALS = {'Material__120', 'silver1'}

# Спрощення (частка полігонів, що лишається)
DECIMATE_TYRE = 0.12
DECIMATE_RIM = 0.2
DECIMATE_BIG = 0.3           # для інших об'єктів > 20 тис. полігонів
DECIMATE_MID = 0.5           # 8–20 тис.
NO_DECIMATE_MATERIALS = {'d_glass', 'r_glass0', 'glass', 'glass0', 'r_glass', 'plate'}  # скло і номер — не чіпаємо

# ---------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
scene = bpy.context.scene

# 1. "Запікаємо" трансформації і прибираємо порожні вузли Sketchfab
meshes = [o for o in scene.objects if o.type == 'MESH']
for o in meshes:
    mw = o.matrix_world.copy()
    o.parent = None
    o.matrix_world = mw
for o in list(scene.objects):
    if o.type != 'MESH':
        bpy.data.objects.remove(o, do_unlink=True)

bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.make_single_user(object=True, obdata=True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def world_bbox(objs):
    pts = [o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx


def mat_name(o):
    return o.data.materials[0].name if o.data.materials and o.data.materials[0] else ''


# 2. Поворот: перед з -X у -Y (90° навколо Z: (x, y) → (-y, x))
R = Matrix.Rotation(math.radians(90), 4, 'Z')
for o in meshes:
    o.data.transform(R)
    o.data.update()

# Шини: матеріал шини і форма "кружечка" (діаметр по Y і Z однаковий, вузькі по X)
def is_round(o, tol=0.08):
    mn, mx = world_bbox([o])
    s = mx - mn
    return abs(s.y - s.z) < tol * max(s.y, s.z) and s.x < 0.6 * s.z

tyres = [o for o in meshes if mat_name(o) == TYRE_MATERIAL and is_round(o)]
assert len(tyres) == 4, f'знайдено шин: {len(tyres)}'

# 3. Нормалізація: метри, центр між осями, низ шин на z = 0, центр по X
mn, mx = world_bbox(meshes)
scale = REAL_LENGTH_M / (mx.y - mn.y)
t_mn, t_mx = world_bbox(tyres)
offset = Vector(((mn.x + mx.x) / 2, (t_mn.y + t_mx.y) / 2, t_mn.z))
M = Matrix.Scale(scale, 4) @ Matrix.Translation(-offset)
for o in meshes:
    o.data.transform(M)
    o.data.update()

# 4. Розкладаємо деталі по колесах
wheels = {}
for t in tyres:
    a, b = world_bbox([t])
    c = (a + b) / 2
    key = ('F' if c.y < 0 else 'R') + ('L' if c.x > 0 else 'R')   # перед = -Y, ліво = +X
    wheels[key] = {'center': c, 'radius': (b.z - a.z) / 2, 'spin': [t], 'static': []}
assert sorted(wheels) == ['FL', 'FR', 'RL', 'RR'], sorted(wheels)

for o in meshes:
    if o in tyres or mat_name(o) not in WHEEL_PART_MATERIALS:
        continue
    a, b = world_bbox([o])
    c, s = (a + b) / 2, b - a
    if s.x > 0.5:            # деталь на всю ширину (вісь, задні супорти разом) — лишається на кузові
        continue
    for key, w in wheels.items():
        if (c - w['center']).length < w['radius']:
            # Кругла і по центру колеса — крутиться (диск, ковпак); інакше — супорт (лише поворот)
            centered = (Vector((c.y, c.z)) - Vector((w['center'].y, w['center'].z))).length < 0.1 * w['radius']
            (w['spin'] if is_round(o, 0.15) and centered else w['static']).append(o)
            break

for key, w in sorted(wheels.items()):
    print(f"WHEEL {key}: spin={[o.name for o in w['spin']]} static={[o.name for o in w['static']]}"
          f" center=({w['center'].x:.3f},{w['center'].y:.3f},{w['center'].z:.3f}) r={w['radius']:.3f}")

# 5. Двері. Окремих об'єктів дверей у моделі нема, але кожна деталь дверей (обшивка, скло,
# молдинги, накладки, ручки, дзеркало) — окремий "острівець" геометрії всередині великих мешів.
# Беремо острівці, що повністю лежать у габаритах дверей, і переносимо їх в об'єкти Door_XX.
# Острівці, спільні для обох дверей (бокове скло, молдинг), ріжемо по B-стійці.
DOOR_Y_FRONT = (-0.88, 0.35)   # передні двері: від переднього краю до B-стійки (перед = -Y); з запасом — дверна карта трохи ширша
DOOR_Y_REAR = (0.24, 1.28)     # задні двері
B_PILLAR_Y = 0.28
DOOR_Z = (0.2, 1.57)
DOOR_X_MIN = 0.70              # зовнішня частина боковини (салон — ближче до центру)
DOOR_X_MIN_WINDOW = 0.55       # вікно "завалене" всередину — для верхньої частини поріг менший
WINDOW_Z = 1.0
wheel_objs = {o for w in wheels.values() for o in w['spin'] + w['static']}


def islands(bm):
    """Групи граней, з'єднаних спільними вершинами."""
    bm.faces.ensure_lookup_table()
    seen, out = set(), []
    for f in bm.faces:
        if f.index in seen:
            continue
        stack, group = [f], []
        seen.add(f.index)
        while stack:
            g = stack.pop()
            group.append(g)
            for v in g.verts:
                for h in v.link_faces:
                    if h.index not in seen:
                        seen.add(h.index)
                        stack.append(h)
        out.append(group)
    return out


def door_side(mn, mx):
    """'L'/'R', якщо острівець у межах боковини дверей, інакше None."""
    for side, sgn in (('L', 1), ('R', -1)):
        xmin = min(sgn * mn.x, sgn * mx.x)
        limit = DOOR_X_MIN_WINDOW if mn.z >= WINDOW_Z else DOOR_X_MIN
        if xmin >= limit and DOOR_Z[0] <= mn.z and mx.z <= DOOR_Z[1]:
            return side
    return None


def extract(src, face_ids, name):
    """Копія src лише з гранями face_ids."""
    new = src.copy()
    new.data = src.data.copy()
    new.name = name
    scene.collection.objects.link(new)
    bm = bmesh.new()
    bm.from_mesh(new.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index not in face_ids], context='FACES')
    bm.to_mesh(new.data)
    bm.free()
    return new


door_parts = {k: [] for k in ('FL', 'FR', 'RL', 'RR')}
for o in list(meshes):
    if o in wheel_objs:
        continue
    bm = bmesh.new()
    bm.from_mesh(o.data)
    assign = {}  # індекс грані → ключ дверей
    for group in islands(bm):
        vs = [v.co for f in group for v in f.verts]
        mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
        mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
        side = door_side(mn, mx)
        if not side:
            continue
        if DOOR_Y_FRONT[0] <= mn.y and mx.y <= DOOR_Y_FRONT[1]:
            for f in group:
                assign[f.index] = 'F' + side
        elif DOOR_Y_REAR[0] <= mn.y and mx.y <= DOOR_Y_REAR[1]:
            for f in group:
                assign[f.index] = 'R' + side
        elif DOOR_Y_FRONT[0] <= mn.y and mx.y <= DOOR_Y_REAR[1]:
            # Спільний для обох дверей (скло, ущільнювач, молдинг) — ріжемо по B-стійці.
            # Довгі грані, що перетинають межу, лишаються на кузові — інакше стирчать з відчинених дверей
            for f in group:
                ys = [v.co.y for v in f.verts]
                if max(ys) <= DOOR_Y_FRONT[1]:
                    assign[f.index] = 'F' + side
                elif min(ys) >= DOOR_Y_REAR[0]:
                    assign[f.index] = 'R' + side
    if not assign:
        bm.free()
        continue
    for key in door_parts:
        ids = {i for i, k in assign.items() if k == key}
        if ids:
            door_parts[key].append(extract(o, ids, f'{o.name}_door{key}'))
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index in assign], context='FACES')
    bm.to_mesh(o.data)
    bm.free()

meshes = [o for o in scene.objects if o.type == 'MESH' and len(o.data.polygons) > 0]
door_objs = {o for parts in door_parts.values() for o in parts}
for key, parts in sorted(door_parts.items()):
    a, b = world_bbox(parts)
    print(f'DOOR {key}: {len(parts)} parts, {sum(len(o.data.polygons) for o in parts)} polys,'
          f' x[{a.x:.2f},{b.x:.2f}] y[{a.y:.2f},{b.y:.2f}] z[{a.z:.2f},{b.z:.2f}]')

# 5b. Супорти — червоні. У моделі вони мають той самий матеріал, що й диски (silver1),
# тому даємо їм окремий. Супорт = деталь silver1, що не крутиться (не кругла / не по центру колеса)
# і вся лежить у межах коліс. Задні супорти в моделі злиті в один об'єкт на обидва боки — він теж підходить.
CALIPER_COLOR = (0.55, 0.02, 0.02, 1.0)   # червоний (лінійні значення)
caliper_mat = bpy.data.materials.new('caliper_red')
caliper_mat.use_nodes = True
bsdf = caliper_mat.node_tree.nodes['Principled BSDF']
bsdf.inputs['Base Color'].default_value = CALIPER_COLOR
bsdf.inputs['Metallic'].default_value = 0.2
bsdf.inputs['Roughness'].default_value = 0.35

spinning = {o for w in wheels.values() for o in w['spin']}

def inside_wheels(o):
    for v in o.data.vertices:
        p = o.matrix_world @ v.co
        if not any((Vector((p.y, p.z)) - Vector((w['center'].y, w['center'].z))).length < w['radius']
                   for w in wheels.values()):
            return False
    return True

for o in meshes:
    if mat_name(o) == 'silver1' and o not in spinning and inside_wheels(o):
        o.data.materials[0] = caliper_mat
        print('CALIPER', o.name)

# 6. Спрощення

def decimate(o, ratio):
    mod = o.modifiers.new('Decimate', 'DECIMATE')
    mod.ratio = ratio
    with bpy.context.temp_override(object=o, active_object=o):
        bpy.ops.object.modifier_apply(modifier=mod.name)

before = sum(len(o.data.polygons) for o in meshes)
for o in meshes:
    n = len(o.data.polygons)
    if o in tyres:
        decimate(o, DECIMATE_TYRE)
    elif o in wheel_objs:
        decimate(o, DECIMATE_RIM)
    elif mat_name(o) in NO_DECIMATE_MATERIALS:
        continue
    elif n > 20000:
        decimate(o, DECIMATE_BIG)
    elif n > 8000:
        decimate(o, DECIMATE_MID)
print(f'POLYS {before} -> {sum(len(o.data.polygons) for o in meshes)}')

# 7. Ієрархія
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

# Двері: pivot на петлях — передній край зовнішньої обшивки, на висоті петель.
# Беремо вершини смуги 0.45–0.95 м (нижче дзеркала), щоб дзеркало не відсунуло вісь назовні
HINGE_Z = (0.45, 0.95)
for key, parts in sorted(door_parts.items()):
    sgn = 1 if key[1] == 'L' else -1
    vs = [o.matrix_world @ v.co for o in parts for v in o.data.vertices]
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

# 8. Експорт
bpy.ops.export_scene.gltf(
    filepath=DST,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_cameras=False,
    export_lights=False,
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=7,
)
print('EXPORTED', DST)
