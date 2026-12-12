"""Five inspection plates from the shipped, decoded GLB. Blender 4.5 / Cycles CPU.

Only rear34 deploys the wing, using the high-speed pose from VehicleLoader.ts.
The cockpit eye in CarRoot coordinates is (0.397, 1.241, -0.136) metres.
Aim along glTF +Z with 15.5 degrees of downward pitch. The straight-wheel
plate uses a 70 degree vertical FOV. A 74 degree FOV gives the rotating rim
21 pixels of clearance at 720p on level ground.

Blender --background --python-exit-code 1 --python blender/render_turntable.py
Development only: -- --draft --view=front34 --samples=5 --scale=70
"""
from pathlib import Path
import math
import sys
import runpy
import bpy
import numpy as np
from mathutils import Matrix, Vector as V

ROOT=Path(__file__).resolve().parents[1]
RENDERS=ROOT/'blender/renders'
GLB=ROOT/'public/assets/models/mercedes_amg_gt63s.glb'
CAMERAS={
    'front34': ((5.65,-7.74,2.17),(0,-.15,.708),65),
    'rear34':  ((-5.86,7.76,2.34),(0,.155,.695),67),
    'profile': ((8.0,0,.72),(0,0,.72),-5.84),
    'closeup': ((3.79,-4.65,1.197),(.512,-1.79,.449),68),
    # LHD eye point. Horizontal sensor 36 mm, vertical FOV 70 degrees at 16:9.
    'cockpit': ((.397,.136,1.241),(.397,-.864,1.241-math.tan(math.radians(15.5))),
                10.125/math.tan(math.radians(35))),
}

def aim(obj,target):
    obj.rotation_euler=(V(target)-obj.location).to_track_quat('-Z','Y').to_euler()

def add_object(name,data,pos):
    obj=bpy.data.objects.new(name,data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location=pos
    return obj

def softbox(name,pos,watts,size,depth,target=(0,0,.5),color=(1,1,1)):
    data=bpy.data.lights.new(name,'AREA')
    data.shape='RECTANGLE'
    data.energy=watts
    data.size=size
    data.size_y=depth
    data.color=color
    light=add_object(name,data,pos)
    aim(light,target)
    return light

def studio(scene):
    scene.world=bpy.data.worlds.new('Studio | neutral fill')
    scene.world.use_nodes=True
    scene.world.node_tree.nodes['Background'].inputs[0].default_value=(.26,.29,.36,1)
    scene.world.node_tree.nodes['Background'].inputs[1].default_value=.32
    # A circular cove removes the horizon from the orthographic elevation.
    size=112
    points=[]
    rings=[(.01,0),(6,0),(8,0)]
    for a in np.linspace(0,math.pi/2,15)[1:]:
        rings.append((8+4*math.sin(a),4-4*math.cos(a)))
    rings.append((12,15))
    for radius,z in rings:
        points.extend([(radius*math.cos(i*2*math.pi/size),radius*math.sin(i*2*math.pi/size),z) for i in range(size)])
    faces=[tuple(range(size))]
    for k in range(len(rings)-1):
        for i in range(size):
            a,b=k*size+i,k*size+(i+1)%size
            faces.append([a+size,b+size,b,a])
    mesh=bpy.data.meshes.new('Infinite sweep')
    mesh.from_pydata(points,[],faces)
    for face in mesh.polygons:
        face.use_smooth=True
    add_object('Cyclorama',mesh,(0,0,-.0001))
    mat=bpy.data.materials.new('Satin gunmetal stage')
    mat.use_nodes=True
    shader=mat.node_tree.nodes['Principled BSDF']
    shader.inputs['Base Color'].default_value=(.165,.181,.208,1)
    shader.inputs['Roughness'].default_value=.395
    shader.inputs['Metallic'].default_value=.17
    mesh.materials.append(mat)
    softbox('Sky',(-1.65,-.75,5.4),530,4.8,2.1,color=(.91,.95,1))
    softbox('Driver key',(3.6,-2.6,3.65),305,4.5,.82,color=(1,.93,.85))
    softbox('Rear ribbon',(-3.6,2.6,2.6),340,5.2,.43,color=(.77,.86,1))
    softbox('Nose ribbon',(-2.7,-4.2,1.96),230,4.5,.26,color=(.79,.89,1))
    softbox('Tail key',(1.7,4.64,2.98),285,4.4,.84,color=(1,.94,.88))
    softbox('Shoulder highlight',(4.8,1,1.94),145,4.8,.27,color=(.89,.94,1))
    softbox('Edge',(-.25,1.85,4.02),180,5.4,.44,color=(.95,.98,1))

def render():
    args=sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
    def option(key,default):
        return next((item.split('=',1)[1] for item in args if item.startswith('--'+key+'=')),default)
    samples=int(option('samples',48))
    scale=int(option('scale',100))
    views=option('view',','.join(CAMERAS)).split(',')
    if '--draft' in args:
        sys.dont_write_bytecode=True
        source=runpy.run_path(str(ROOT/'blender/build_mercedes.py'))
        source['build']()
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        result=bpy.ops.import_scene.gltf(filepath=str(GLB),import_shading='NORMALS',merge_vertices=False)
        assert 'FINISHED' in result
    scene=bpy.context.scene
    scene.render.engine='CYCLES'
    scene.cycles.device='CPU'
    scene.cycles.samples=samples
    scene.cycles.use_adaptive_sampling=False
    scene.cycles.use_denoising=True
    scene.cycles.denoiser='OPENIMAGEDENOISE'
    scene.cycles.denoising_input_passes='RGB_ALBEDO_NORMAL'
    scene.cycles.seed=63
    scene.cycles.max_bounces=6
    scene.cycles.diffuse_bounces=2
    scene.cycles.glossy_bounces=4
    scene.cycles.transparent_max_bounces=12
    scene.cycles.sample_clamp_indirect=3.5
    scene.render.resolution_x=1280
    scene.render.resolution_y=720
    scene.render.resolution_percentage=scale
    scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGB'
    scene.render.image_settings.color_depth='8'
    scene.render.image_settings.compression=20
    scene.render.film_transparent=False
    scene.view_settings.view_transform='AgX'
    scene.view_settings.look='AgX - Medium High Contrast'
    scene.view_settings.exposure=-.2
    scene.render.use_persistent_data=True
    studio(scene)
    cabin_lights=[
        softbox('Cabin fill',(.31,.055,1.274),4.2,.77,.22,(.325,-.47,.774),(.87,.93,1)),
        softbox('Console glint',(-.28,-.21,1.28),2.1,.54,.12,(.28,-.51,.753),(1,.9,.8)),
        softbox('Left cove wash',(1.95,-7.8,3.25),360,2.7,1.2,(4.5,-10.7,2.1),(.62,.79,1)),
        softbox('Right cove wash',(-2.7,-7.8,3.1),302,2.7,1.2,(-4.6,-10.6,2.1),(.69,.83,1)),
        softbox('Hood ribbon',(.87,-4.8,1.34),17,.29,1.7,(.42,-1.5,.9),(.84,.91,1)),
    ]
    camera=add_object('Inspection',bpy.data.cameras.new('Inspection optics'),(0,0,0))
    scene.camera=camera
    wing=scene.objects['ActiveSpoiler']
    stowed=wing.matrix_basis.copy()
    # glTF +Y is Blender +Z. The hinge rotates about local +X in both spaces.
    deployed=Matrix.Translation((0,0,.103)) @ stowed @ Matrix.Rotation(.157,4,'X')
    RENDERS.mkdir(parents=True,exist_ok=True)
    for view in views:
        for light in cabin_lights:
            light.hide_render=view!='cockpit'
        pos,focus,focal=CAMERAS[view]
        camera.location=pos
        aim(camera,focus)
        camera.data.type='ORTHO' if focal<0 else 'PERSP'
        if focal<0:
            camera.data.ortho_scale=-focal
        else:
            camera.data.lens=focal
        camera.data.clip_start=.04
        camera.data.clip_end=120
        scene.render.filepath=str(RENDERS/('mercedes_'+view+'.png'))
        print('Rendering',view,'deployed' if view=='rear34' else 'stowed',scene.render.filepath,flush=True)
        try:
            if view=='rear34':
                wing.matrix_basis=deployed
            bpy.ops.render.render(write_still=True)
        finally:
            wing.matrix_basis=stowed

if __name__=='__main__':
    render()
