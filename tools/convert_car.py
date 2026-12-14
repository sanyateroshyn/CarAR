"""
Конвертація FBX-моделі машини (налаштовано під Mazda RX7: назви коліс, довжина, скло — нижче) в GLB для вебу (запуск у Blender без інтерфейсу):

  "C:/Program Files/Blender Foundation/Blender 3.6/blender.exe" -b --factory-startup ^
      --python tools/convert_car.py -- "CarModel/RX7/Mazda RX7 Tuned.fbx" models/rx7.glb

Що робить:
  1. Імпортує FBX, прибирає камеру/світло, "запікає" всі трансформації.
  2. Нормалізує: реальні метри, центр між осями, колеса стоять на висоті 0.
  3. Спрощує важкі деталі (диски, гальма) — на іграшковому масштабі різниці не видно.
  4. Розрізає "Tyres F / Rims F / Disk F" (обидва колеса в одному об'єкті) на ліве і праве.
  5. Будує ієрархію коліс, як у нашому car.js:
        Wheel_FL (поворот кермом)      ← супорт (не крутиться)
          └─ Spin_FL (обертання)       ← шина, диск, гальмівний диск
  6. Експортує GLB зі стисненням Draco.

Осі: у Blender перед машини = -Y, верх = +Z. Після експорту в glTF (Y-up):
перед = +Z, ліво = +X, верх = +Y — саме так, як очікує наш код.
"""
import sys
import bpy
import bmesh
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, DST = argv[0], argv[1]

REAL_LENGTH_M = 4.3          # довжина Mazda RX7, м
DECIMATE = {                 # ступінь спрощення: частка полігонів, що залишається
    'Rims  F': 0.3, 'Rims R': 0.3,
    'Disk F': 0.35, 'Disk R': 0.35,
    'Wing': 0.5,
}
STATIC_BRAKE_MATERIALS = {'Caliper', 'Connector blue'}   # не крутяться разом з колесом
GLASS_MATERIALS = {'Window Glass', 'Gkass', 'Glass 2'}

# ---------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=SRC)
scene = bpy.context.scene

# 1. Прибираємо все, крім мешів
for o in list(scene.objects):
    if o.type != 'MESH':
        bpy.data.objects.remove(o, do_unlink=True) if o.type in {'CAMERA', 'LIGHT'} else None

meshes = [o for o in scene.objects if o.type == 'MESH']
for o in meshes:
    mw = o.matrix_world.copy()
    o.parent = None
    o.matrix_world = mw
for o in list(scene.objects):
    if o.type == 'EMPTY':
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

# 2. Нормалізація: метри, центр між осями, низ шин на z = 0
by_name = {o.name: o for o in meshes}
mn, mx = world_bbox(meshes)
scale = REAL_LENGTH_M / (mx.y - mn.y)

tf_mn, tf_mx = world_bbox([by_name['Tyres F']])
tr_mn, tr_mx = world_bbox([by_name['Tyres R']])
axle_mid_y = ((tf_mn.y + tf_mx.y) / 2 + (tr_mn.y + tr_mx.y) / 2) / 2
ground_z = min(tf_mn.z, tr_mn.z)
offset = Vector((0.0, axle_mid_y, ground_z))

M = Matrix.Scale(scale, 4) @ Matrix.Translation(-offset)
for o in meshes:
    o.data.transform(M)
    o.data.update()

# 3. Спрощення
for name, ratio in DECIMATE.items():
    o = by_name.get(name)
    if not o:
        continue
    mod = o.modifiers.new('Decimate', 'DECIMATE')
    mod.ratio = ratio
    with bpy.context.temp_override(object=o, active_object=o):
        bpy.ops.object.modifier_apply(modifier=mod.name)

# 4. Розрізання на ліве/праве і відділення супортів
def copy_keep(src, name, keep_vert=None, drop_mats=None, keep_mats=None):
    """Копія об'єкта, де лишаються лише потрібні вершини/матеріали."""
    new = src.copy()
    new.data = src.data.copy()
    new.name = name
    scene.collection.objects.link(new)
    bm = bmesh.new()
    bm.from_mesh(new.data)
    mats = [m.name if m else '' for m in new.data.materials]
    faces = []
    for f in bm.faces:
        mname = mats[f.material_index] if f.material_index < len(mats) else ''
        if keep_vert and not all(keep_vert(v.co) for v in f.verts):
            faces.append(f)
        elif drop_mats and mname in drop_mats:
            faces.append(f)
        elif keep_mats is not None and mname not in keep_mats:
            faces.append(f)
    bmesh.ops.delete(bm, geom=faces, context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    bm.to_mesh(new.data)
    bm.free()
    if len(new.data.polygons) == 0:
        bpy.data.objects.remove(new, do_unlink=True)
        return None
    return new

left = lambda co: co.x > 0     # ліво = +X
right = lambda co: co.x <= 0

wheels = {}  # 'FL' -> {'spin': [...], 'static': [...]}
for axle, suffix in (('F', 'F'), ('R', 'R')):
    tyres = by_name['Tyres ' + suffix]
    rims = by_name['Rims  F'] if suffix == 'F' else by_name['Rims R']
    disk = by_name['Disk ' + suffix]
    for side, pred in (('L', left), ('R', right)):
        key = axle + side
        spin = [
            copy_keep(tyres, f'Tyre_{key}', keep_vert=pred),
            copy_keep(rims, f'Rim_{key}', keep_vert=pred),
            copy_keep(disk, f'Disk_{key}', keep_vert=pred, drop_mats=STATIC_BRAKE_MATERIALS),
        ]
        static = [copy_keep(disk, f'Caliper_{key}', keep_vert=pred, keep_mats=STATIC_BRAKE_MATERIALS)]
        wheels[key] = {'spin': [o for o in spin if o], 'static': [o for o in static if o]}
    for o in (tyres, rims, disk):
        bpy.data.objects.remove(o, do_unlink=True)

# 5. Ієрархія коліс
def make_empty(name, location, parent=None):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    e.empty_display_size = 0.2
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

for key, parts in wheels.items():
    tyre = next(o for o in parts['spin'] if o.name.startswith('Tyre'))
    t_mn, t_mx = world_bbox([tyre])
    center = (t_mn + t_mx) / 2
    pivot = make_empty(f'Wheel_{key}', center, parent=root)
    spin = make_empty(f'Spin_{key}', center, parent=pivot)
    for o in parts['spin']:
        parent_keep(o, spin)
    for o in parts['static']:
        parent_keep(o, pivot)
    radius = (t_mx.z - t_mn.z) / 2
    print(f'WHEEL {key}: center=({center.x:.3f},{center.y:.3f},{center.z:.3f}) radius={radius:.3f}')

body = [o for o in scene.objects if o.type == 'MESH' and o.parent is None]
body_grp = make_empty('Body', Vector((0, 0, 0)), parent=root)
for o in body:
    parent_keep(o, body_grp)

# 6. Матеріали: скло прозоре
for m in bpy.data.materials:
    if m.name in GLASS_MATERIALS and m.use_nodes:
        bsdf = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if bsdf:
            bsdf.inputs['Alpha'].default_value = 0.35
            m.blend_method = 'BLEND'

total = sum(len(o.data.polygons) for o in scene.objects if o.type == 'MESH')
mn, mx = world_bbox([o for o in scene.objects if o.type == 'MESH'])
print(f'TOTAL POLYS {total}')
print(f'BBOX x[{mn.x:.3f},{mx.x:.3f}] y[{mn.y:.3f},{mx.y:.3f}] z[{mn.z:.3f},{mx.z:.3f}]')

# 7. Експорт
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
