"""
Доопрацьована вручну версія MPS (CarModel/MPS/mps.glb: задні двері Door_RL/RR і кришка багажника Trunk)
→ models/mps.glb з виправленнями:

  "C:/Program Files/Blender Foundation/Blender 3.6/blender.exe" -b --factory-startup ^
      --python tools/patch_mps.py -- CarModel/MPS/mps.glb models/mps.glb

Що виправляє:
  - чорні грані підлоги/перегородки багажника, що потрапили в кришку (Gate_*_BODY_A, матеріал black,
    всередині машини) — повертаються на кузов, інакше при відчиненому багажнику стирчать у повітрі.
  - лишає лише 4 перші варіанти тюнінгу (KEEP_KITS / KEEP_HOODS), решту деталей видаляє —
    так їх і в застосунку нема (js/models.js), і файл менший.
Позначки тюнінгу (extras kits / hood) зберігаються.
"""
import sys
import bpy
import bmesh

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, DST = argv[0], argv[1]

# У Blender після імпорту glTF: перед машини = -Y (glTF +Z), верх = +Z.
# Задня поверхня кришки — на glTF z < -1.84; все, що ближче до центру, — всередині кузова
INSIDE_Y = 1.84   # Blender y = -glTF z

KEEP_KITS = {'KIT00', 'KIT01', 'KIT02', 'KIT03'}            # сток + 3 обвіси (широкі кузови KITW — прибрано)
KEEP_HOODS = {'KIT00', 'STYLE01', 'STYLE02', 'STYLE03'}     # сток + 3 капоти

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
scene = bpy.context.scene
body = scene.objects['Body']

# Зайві варіанти тюнінгу
removed = 0
for ob in list(scene.objects):
    kits, hood = ob.get('kits'), ob.get('hood')
    if (kits and not KEEP_KITS & set(kits.split())) or (hood and not KEEP_HOODS & set(hood.split())):
        bpy.data.objects.remove(ob, do_unlink=True)
        removed += 1
print(f'removed {removed} tuning parts')


def move_faces(src, name, pred):
    """Грані src, для яких pred(face, matrix) == True, — в окремий об'єкт під Body"""
    dst = src.copy()
    dst.data = src.data.copy()
    dst.name = name
    scene.collection.objects.link(dst)
    mw = src.matrix_world.copy()
    for ob, keep_sel in ((dst, True), (src, False)):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if pred(f, mw) != keep_sel], context='FACES')
        bm.to_mesh(ob.data)
        bm.free()
    dst.parent = body
    dst.matrix_parent_inverse = body.matrix_world.inverted()
    dst.matrix_world = mw
    return dst


for ob in [o for o in scene.objects if o.type == 'MESH' and o.name.startswith('Gate_') and o.name.endswith('_BODY_A')]:
    mats = ob.data.materials

    def inside_black(f, mw, mats=mats):
        c = mw @ f.calc_center_median()
        return mats[f.material_index].name == 'black' and c.y < INSIDE_Y

    n = sum(1 for p in ob.data.polygons if mats[p.material_index].name == 'black'
            and (ob.matrix_world @ p.center).y < INSIDE_Y)
    if not n:
        continue
    moved = move_faces(ob, 'Floor_' + ob.name[len('Gate_'):], inside_black)
    print(f'{ob.name}: {n} faces → Body/{moved.name} (kits={moved.get("kits")})')

bpy.ops.export_scene.gltf(
    filepath=DST,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_cameras=False,
    export_lights=False,
    export_extras=True,
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=7,
)
print('EXPORTED', DST)
