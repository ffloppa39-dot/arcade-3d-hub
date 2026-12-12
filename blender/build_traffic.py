"""AUTOBAHN APEX • Traffic fleet, metres, nose towards Blender -Y.

Blender 4.5.9 --background --python-exit-code 1 --python blender/build_traffic.py
Optional arguments after -- : export, render, front, rear, detail, or one model name.
The render path deliberately reads the delivered, compressed GLBs back from disk.
Geometry, GLB validation and stage utilities are shared with build_props.py.
"""
import bpy
import numpy as np
from mathutils import Vector, Matrix, Quaternion
from mathutils.bvhtree import BVHTree
from math import pi, sin, cos, sqrt, exp, radians, atan2, copysign
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
import sys, os, json, struct, random, bisect

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / 'public' / 'assets' / 'models'
RENDERS = ROOT / 'blender' / 'renders'
TAU = 2*pi
V = Vector
args = set(sys.argv[sys.argv.index('--')+1:]) if '--' in sys.argv else set()
def clamp(t, a=0., b=1.):
    return max(a, min(b, t))
def mix(a, b, t):
    return a+(b-a)*t
def ease(t):
    t=clamp(t)
    return t*t*(3-2*t)
def seq(a,b,n):
    return [mix(a,b,i/n) for i in range(n+1)]
def sRGB(c):
    if not isinstance(c,str): return tuple(c)
    def to_linear(n):
        return n/12.92 if n<=.04045 else ((n+.055)/1.055)**2.4
    return tuple(to_linear(int(c[i:i+2],16)/255) for i in (0,2,4))
def rgba(c):
    c=sRGB(c)
    return c if len(c)==4 else (*c,1.)
def spline(knots):
    """Shape-preserving cubic Hermite. Flat extrema keep wheel and roof bounds exact."""
    xs, ys=zip(*knots)
    slopes=[(ys[i+1]-ys[i])/(xs[i+1]-xs[i]) for i in range(len(xs)-1)]
    tangents=[slopes[0]] + [(0 if m*n<=0 else 2*m*n/(m+n))
                  for m,n in zip(slopes,slopes[1:])] + [slopes[-1]]
    def at(x):
        i=max(0,min(len(xs)-2,bisect.bisect_right(xs,x)-1))
        h=xs[i+1]-xs[i]
        t=clamp((x-xs[i])/h)
        return mix(ys[i],ys[i+1],ease(t))+h*t*(1-t)*((1-t)*tangents[i]-t*tangents[i+1])
    return at
def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.system='METRIC'
    MODELS.mkdir(parents=True,exist_ok=True)
    RENDERS.mkdir(parents=True,exist_ok=True)
def empty(name):
    o=bpy.data.objects.new(name,None)
    bpy.context.scene.collection.objects.link(o)
    return o
def material(name, color, metal=0., rough=.44, coat=0., emit=None, power=1., alpha=1., tint=False, double=False):
    m=bpy.data.materials.new(name)
    m.use_nodes=True
    m.use_backface_culling=not double
    rgb=sRGB(color)
    m.diffuse_color=(*rgb[:3],alpha)
    tree=m.node_tree
    b=tree.nodes.get('Principled BSDF')
    for k,v in [('Base Color',rgba(rgb)),('Metallic',metal),('Roughness',rough),
                ('Coat Weight',coat),('Coat Roughness',.105 if coat else 0.),('Alpha',alpha)]:
        b.inputs[k].default_value=v
    if emit is not None:
        b.inputs['Emission Color'].default_value=rgba(emit)
        b.inputs['Emission Strength'].default_value=power
    if tint:
        vc=tree.nodes.new('ShaderNodeVertexColor')
        vc.layer_name='Tint'
        vc.location=(-410,230)
        tree.links.new(vc.outputs['Color'],b.inputs['Base Color'])
    if alpha<1:
        m.surface_render_method='DITHERED'
        m.use_transparency_overlap=False
    return m

class Mesh:
    """Indexed patch builder. Only split vertices at hard edges, UV seams or separate parts."""
    def __init__(self):
        self.verts=[]; self.faces=[]; self.indices=[]; self.smooth=[]; self.mats=[]
        self.col=[]; self.uv=[]
    def vert(self,p,c=None,uv=None):
        self.verts.append(tuple(p))
        self.col.append(rgba(c) if c is not None else None)
        self.uv.append(uv)
        return len(self.verts)-1
    def face(self,ids,m,smooth=True,flip=False):
        ids=tuple(reversed(ids)) if flip else tuple(ids)
        if m not in self.mats: self.mats.append(m)
        self.faces.append(ids); self.indices.append(self.mats.index(m)); self.smooth.append(smooth)
    def grid(self,rows,m,flip=False,smooth=True,loop=False):
        for i,(a,b) in enumerate(zip(rows,rows[1:])):
            for j in range(len(a) if loop else len(a)-1):
                k=(j+1)%len(a)
                mat=m(i,j) if callable(m) else m
                if mat is not None: self.face((a[j],b[j],b[k],a[k]),mat,smooth,flip)
    def patch(self,pts,m,flip=False,smooth=True,loop=False,c=None):
        rows=[[self.vert(p,c) for p in row] for row in pts]
        self.grid(rows,m,flip,smooth,loop)
        return rows
    def poly(self,pts,m,normal=None,c=None,smooth=False):
        ps=[V(p) for p in pts]
        flip=normal is not None and (ps[1]-ps[0]).cross(ps[2]-ps[0]).dot(V(normal))<0
        self.face([self.vert(p,c) for p in ps],m,smooth,flip)
    def rod(self,a,b,ra,rb,m,n=10,c=None,caps=True):
        a,b=V(a),V(b); d=(b-a).normalized()
        u=d.orthogonal().normalized(); v=d.cross(u)
        rays=[u*cos(i*TAU/n)+v*sin(i*TAU/n) for i in range(n)]
        rows=[[self.vert(p+e*r,c) for e in rays] for p,r in ((a,ra),(b,rb))]
        self.grid(rows,m,flip=True,loop=True)
        if caps:
            self.face(rows[0],m,False,True); self.face(rows[1],m,False)
    def tube(self,points,r,m,n=6,c=None,closed=False):
        ps=[V(p) for p in points]
        rows=[]; u=None
        for i,p in enumerate(ps):
            d=(ps[(i+1)%len(ps)]-ps[i-1] if closed else
               ps[min(i+1,len(ps)-1)]-ps[max(0,i-1)]).normalized()
            if u is None: u=d.orthogonal().normalized()
            u=(u-d*d.dot(u)).normalized()
            v=d.cross(u)
            rad=r[i] if isinstance(r,(list,tuple)) else r
            rows.append([self.vert(p+rad*(u*cos(TAU*j/n)+v*sin(TAU*j/n)),c) for j in range(n)])
        self.grid(rows+([rows[0]] if closed else []),m,flip=True,loop=True)
        if not closed:
            self.face(rows[0],m,False,True);self.face(rows[-1],m,False)
    def blob(self,p,rs,m,n=12,bands=6,c=None,tilt=0.):
        rows=[]
        def xyz(x,y,z):
            return (p[0]+x,p[1]+y*cos(tilt)-z*sin(tilt),p[2]+z*cos(tilt)+y*sin(tilt))
        for i in range(1,bands):
            a=pi*(i/bands-.5)
            rows.append([self.vert(xyz(rs[0]*cos(a)*cos(TAU*j/n),rs[1]*cos(a)*sin(TAU*j/n),rs[2]*sin(a)),c) for j in range(n)])
        self.grid(rows,m,flip=True,loop=True)
        for k,sgn in ((0,-1),(-1,1)):
            pole=self.vert(xyz(0,0,rs[2]*sgn),c)
            for j in range(n):
                self.face([rows[k][j],rows[k][(j+1)%n],pole],m,True,sgn<0)
    def box(self,p,sz,m,c=None):
        a,b,h=[q*.5 for q in sz]
        x,y,z=p
        rows=[[self.vert((x+u,y+v,z+w),c) for u,v in ((-a,-b),(a,-b),(a,b),(-a,b))] for w in (-h,h)]
        self.grid(rows,m,flip=True,smooth=False,loop=True)
        self.face(rows[0],m,False,True); self.face(rows[1],m,False)
    def make(self,name,parent=None,loc=(0,0,0)):
        data=bpy.data.meshes.new(name)
        if name=='BodyShell':
            # Share tangent normals across the two halves of the hood and the bumper returns.
            lookup={}; verts=[]; ids=[]
            for p in self.verts:
                k=tuple(round(q,6) for q in p)
                if k not in lookup:
                    lookup[k]=len(verts)
                    verts.append(p)
                ids.append(lookup[k])
            data.from_pydata(verts,[],[tuple(ids[i] for i in face) for face in self.faces])
        else:
            data.from_pydata(self.verts,[],self.faces)
        for m in self.mats:data.materials.append(m)
        data.polygons.foreach_set('material_index',self.indices)
        data.polygons.foreach_set('use_smooth',self.smooth)
        if any(q is not None for q in self.col):
            colors=data.color_attributes.new(name='Tint',type='FLOAT_COLOR',domain='POINT')
            colors.data.foreach_set('color',[a for q in self.col for a in (q or (1,1,1,1))])
            data.color_attributes.active_color=colors
        if any(q is not None for q in self.uv):
            uv=data.uv_layers.new(name='UVMap')
            uv.data.foreach_set('uv',[a for l in data.loops for a in (self.uv[l.vertex_index] or (.012,.012))])
        data.update()
        ob=bpy.data.objects.new(name,data)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent=parent; ob.location=loc
        return ob

def glb_data(path):
    raw=path.read_bytes()
    mag,v,length,n,key=struct.unpack_from('<4s4I',raw,0)
    assert mag==b'glTF' and length==len(raw) and v==2 and key==0x4e4f534a
    return json.loads(raw[20:20+n])

def validate(path,height,tri_limit=None,spec=None):
    """Read back world-space bounds and triangle counts from the actual GLB JSON."""
    g=glb_data(path)
    assert 'KHR_draco_mesh_compression' in g['extensionsRequired']
    assert not any('uri' in i for i in g.get('images',[]))
    nodes=g['nodes']; mats=g.get('materials',[])
    byname={node['name']:node for node in nodes}
    def visit(i,parent):
        node=nodes[i]
        assert 'matrix' not in node and 'rotation' not in node
        offset=parent+V(node.get('translation',(0.,0.,0.)))
        lo=[float('inf')]*3; hi=[-float('inf')]*3; tris=0
        def include(a,b):
            for axis in range(3):lo[axis]=min(lo[axis],a[axis]);hi[axis]=max(hi[axis],b[axis])
        if 'mesh' in node:
            for prim in g['meshes'][node['mesh']]['primitives']:
                assert 'KHR_draco_mesh_compression' in prim['extensions']
                assert prim.get('mode',4)==4 and 'NORMAL' in prim['attributes']
                acc=g['accessors'][prim['attributes']['POSITION']]
                include(V(acc['min'])+offset,V(acc['max'])+offset)
                tris+=g['accessors'][prim['indices']]['count']//3
        for j in node.get('children',[]):
            a,b,t=visit(j,offset);include(a,b);tris+=t
        if node['name'].startswith('Wheel_'):
            assert abs(lo[1])<1e-5 and abs(hi[1]-2*spec.R)<1e-5
            assert abs((hi[2]+lo[2])/2-offset.z)<1e-5
        return lo,hi,tris
    roots=g['scenes'][g.get('scene',0)]['nodes']
    assert len(roots)==1
    a,b,t=visit(roots[0],V((0,0,0)))
    size=path.stat().st_size
    print('GLB',path.stem, size,'bytes',t,'tris',
          'glTF bounds',tuple(round(v,5) for v in a),tuple(round(v,5) for v in b),flush=True)
    assert abs(a[1])<1e-5 and abs(b[1]-height)<.003, (path.name,a,b)
    if tri_limit: assert t<tri_limit, (path.name,t,tri_limit)
    if spec:
        assert 14000<=t<=22000 and size<1200000,(path.name,t,size)
        assert abs(b[0]+a[0])<1e-4
        assert abs(a[2]+spec.L*.5)<.008 and abs(b[2]-spec.L*.5)<.008,(a,b)
        assert byname['CarRoot']==nodes[roots[0]]
        assert byname['CarRoot'].get('translation',[0,0,0])==[0,0,0]
        for name,mat in [('BodyShell','Mat_BodyPaint')]+[('Light_'+s,'Mat_'+s.replace('_','')+'_Emissive')
                  for s in ('Headlight','Taillight','Brake','Blinker_L','Blinker_R')]:
            prims=g['meshes'][byname[name]['mesh']]['primitives']
            assert any(mats[p['material']]['name']==mat for p in prims),(name,mat)
            if name.startswith('Light_'):
                assert len(prims)==1 and max(mats[prims[0]['material']]['emissiveFactor'])>0
        for axle,side in [('F','L'),('F','R'),('R','L'),('R','R')]:
            w=byname['Wheel_'+axle+side]
            p=V(w['translation'])
            assert abs(p.y-spec.R)<1e-6 and abs(p.z-(1 if axle=='F' else -1)*spec.B/2)<1e-6
            assert abs(p.x-(1 if side=='L' else -1)*(spec.W/2-spec.tire*.5-.022))<1e-6 and 'scale' not in w
        assert 'KHR_materials_clearcoat' in next(x for x in mats if x['name']=='Mat_BodyPaint')['extensions']
        lamps=[byname['Light_'+s] for s in ['Headlight','Taillight']]
        for lamp,sgn in zip(lamps,(1,-1)):
            for p in g['meshes'][lamp['mesh']]['primitives']:
                ac=g['accessors'][p['attributes']['POSITION']]
                assert all(ac[k][2]*sgn>0 for k in ('min','max'))
    return g

def export(path,height,tri_limit=None,spec=None):
    path.parent.mkdir(parents=True,exist_ok=True)
    bpy.context.view_layer.update()
    result=bpy.ops.export_scene.gltf(filepath=str(path),export_format='GLB',export_yup=True,
        export_draco_mesh_compression_enable=True,export_draco_mesh_compression_level=6,
        export_draco_position_quantization=16,export_draco_normal_quantization=12,
        export_draco_texcoord_quantization=14,export_draco_color_quantization=10,
        export_materials='EXPORT',export_vertex_color='ACTIVE',export_texcoords=True,
        export_normals=True,export_animations=False,export_cameras=False,export_lights=False,
        export_image_format='AUTO',export_extras=False)
    assert result=={'FINISHED'}
    return validate(path,height,tri_limit,spec)

def load(path):
    prev=set(bpy.data.objects)
    result=bpy.ops.import_scene.gltf(filepath=str(path),merge_vertices=False,import_shading='NORMALS')
    assert result=={'FINISHED'}
    fresh_objs=set(bpy.data.objects)-prev
    roots=[o for o in fresh_objs if not o.parent]
    assert len(roots)==1
    return roots[0]

def light(name,pos,target,watts,size,height,color):
    l=bpy.data.lights.new(name,'AREA')
    l.energy=watts; l.shape='RECTANGLE'; l.size=size; l.size_y=height; l.color=color
    obj=bpy.data.objects.new(name,l); bpy.context.scene.collection.objects.link(obj)
    obj.location=pos; obj.rotation_euler=(V(target)-V(pos)).to_track_quat('-Z','Y').to_euler()
    return obj

def stage():
    s=bpy.context.scene
    s.render.engine='CYCLES'; s.cycles.device='CPU'
    s.cycles.samples=40; s.cycles.use_adaptive_sampling=True; s.cycles.adaptive_threshold=.015
    s.cycles.adaptive_min_samples=12; s.cycles.use_denoising=True; s.cycles.denoiser='OPENIMAGEDENOISE'
    s.cycles.max_bounces=5; s.cycles.diffuse_bounces=2; s.cycles.glossy_bounces=3
    s.cycles.transparent_max_bounces=16
    s.render.threads_mode='FIXED'; s.render.threads=min(8,os.cpu_count() or 4)
    s.render.resolution_x=1280; s.render.resolution_y=720; s.render.resolution_percentage=100
    s.render.image_settings.file_format='PNG';s.render.image_settings.color_mode='RGB'
    s.render.image_settings.color_depth='8';s.render.use_file_extension=True
    s.render.film_transparent=False
    s.view_settings.view_transform='AgX'
    s.view_settings.look='AgX - Medium High Contrast'
    world=bpy.data.worlds.new('Northlight')
    world.use_nodes=True
    world.node_tree.nodes['Background'].inputs['Color'].default_value=(.67,.77,.92,1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value=.53
    s.world=world
    floor=Mesh()
    floor.poly([(-200,-200,0),(200,-200,0),(200,200,0),(-200,200,0)],
               material('Gallery concrete','969fa6',.04,.49))
    floor.make('Studio floor')
    camdata=bpy.data.cameras.new('Inspection')
    cam=bpy.data.objects.new('Inspection',camdata)
    s.collection.objects.link(cam);s.camera=cam
    camdata.clip_end=310.
    return s,cam

def look(cam,eye,target,ortho=0,lens=52):
    cam.location=eye;cam.rotation_euler=(V(target)-V(eye)).to_track_quat('-Z','Y').to_euler()
    cam.data.type='ORTHO' if ortho else 'PERSP'
    if ortho: cam.data.ortho_scale=ortho
    cam.data.lens=lens
    bpy.context.view_layer.update()

def render(s,name):
    out=RENDERS/(name+'.png')
    s.render.filepath=str(out)
    print('Rendering',out,flush=True)
    assert bpy.ops.render.render(write_still=True)=={'FINISHED'}
    with out.open('rb') as f:
        header=f.read(24)
        assert header[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',header[16:])==(s.render.resolution_x,s.render.resolution_y)

@dataclass(frozen=True)
class Spec:
    name:str
    L:float; W:float; H:float; B:float; R:float
    tire:float; rim:float; spokes:int; color:str
    sill:float; roof_width:float
    cabin:tuple     # A-pillar toe / roof lead / roof trail / C-pillar toe, fractions of length
    belt:tuple      # bonnet lip, axle swell, scuttle, belt, rear haunch, boot lip (m)
    posts:tuple     # Door posts along greenhouse
    rake:float

FLEET=[
  Spec('sedan',4.80,1.86,1.44,2.86,.34,.230,.715,7,'9baebd',.132,.664,
       (.268,.473,.634,.866),(.725,.867,.918,.919,.995,.932),(.467,.777),.116),
  Spec('suv',4.85,1.98,1.72,2.90,.39,.261,.690,5,'204f76',.202,.671,
       (.236,.454,.710,.938),(.908,1.054,1.097,1.085,1.17,1.080),(.424,.747),.121),
  Spec('hatchback',4.30,1.80,1.46,2.64,.32,.217,.735,5,'dfad24',.133,.668,
       (.211,.424,.728,.940),(.681,.805,.880,.903,.987,.931),(.451,.748),.108),
  Spec('coupe',4.65,1.88,1.35,2.76,.34,.249,.769,5,'ad1d2f',.112,.646,
       (.282,.490,.590,.90),(.69,.831,.885,.881,.984,.921),(.535,),.15),
  Spec('van',5.15,1.96,1.98,3.20,.36,.220,.630,7,'d6d9d7',.17,.693,
       (.167,.382,.840,.971),(.822,1.025,1.076,1.059,1.12,1.079),(.334,.655),.085),
]

# References: G30 530e, FY Q5 45 TFSI, Golf VIII GTI, G82 M4 and W447 V250 d Long.
# Reference dimensions (L/W/H/wheelbase) are in metres. The road/physics envelope
# in FLEET is the source of truth for the game. --catalog uses production dimensions.
CATALOG={
    'sedan':     ('BMW 530e G30',          4.936,1.868,1.479,2.975,'M','KE','530'),
    'suv':       ('Audi Q5 FY',            4.682,1.893,1.662,2.819,'IN','AQ','505'),
    'hatchback': ('Volkswagen Golf GTI 8', 4.284,1.789,1.456,2.636,'WOB','GT','808'),
    'coupe':     ('BMW M4 G82',            4.803,1.887,1.391,2.857,'M','CX','482'),
    'van':       ('Mercedes V250d W447',   5.140,1.928,1.901,3.200,'S','MV','250')}
if 'catalog' in args:
    from dataclasses import replace
    FLEET=[replace(s,L=l,W=w,H=h,B=b) for s in FLEET for l,w,h,b in [CATALOG[s.name][1:5]]]

class Atlas:
    """Draw non-emissive fine details in one embedded, mipmapped texture.
    No downloaded artwork or fonts. Coordinates are top-left, in atlas pixels."""
    plate=(3,3,1021,215); badge=(12,230,285,503); mesh=(3,535,1021,1019)
    word=(321,248,1004,366); carbon=(321,384,1004,511)
    def __init__(self,spec):
        self.pixels=np.full((1024,1024,4),255,dtype=np.uint8)
        self.pixels[:,:,:3]=[17,21,25]
        self.plate_art(*CATALOG[spec.name][5:])
        self.emblem(spec)
        self.patterns(spec)
        img=bpy.data.images.new(spec.name+'_details',width=1024,height=1024,alpha=False,float_buffer=False)
        img.file_format='PNG';img.colorspace_settings.name='sRGB'
        img.pixels.foreach_set((np.flipud(self.pixels).astype('float32')/255.).ravel())
        img.update();img.pack()
        mat=material('Mat_ExteriorDetails','ffffff',.285,.313,.18)
        nodes=mat.node_tree.nodes
        tex=nodes.new('ShaderNodeTexImage');tex.image=img;tex.location=(-495,125)
        mat.node_tree.links.new(tex.outputs['Color'],nodes.get('Principled BSDF').inputs['Base Color'])
        self.mat=mat
    def uv(self,rect,u,v):
        a,b,c,d=rect
        return (mix(a,c,clamp(u))/1024,1-mix(b,d,clamp(v))/1024)
    def rect(self,x0,y0,x1,y1,col):
        self.pixels[int(y0):int(y1),int(x0):int(x1),:3]=col
    def dot(self,x,y,r,col):
        l=int(x-r-2);t=int(y-r-2);a=int(x+r+3);b=int(y+r+3)
        yy,xx=np.ogrid[t:b,l:a]
        self.pixels[t:b,l:a,:3][(xx-x)**2+(yy-y)**2<r*r]=col
    def stroke(self,points,w,col):
        for p,q in zip(points,points[1:]):
            x,y=p;dx=q[0]-x;dy=q[1]-y
            a=max(0,int(min(x,q[0])-w-1));b=min(1024,int(max(x,q[0])+w+2))
            c=max(0,int(min(y,q[1])-w-1));d=min(1024,int(max(y,q[1])+w+2))
            yy,xx=np.ogrid[c:d,a:b]
            f=np.clip(((xx-x)*dx+(yy-y)*dy)/max(1,dx*dx+dy*dy),0,1)
            mask=(xx-x-dx*f)**2+(yy-y-dy*f)**2<=(w*.5)**2
            self.pixels[c:d,a:b,:3][mask]=col
    def label(self,text,x,y,width,height,pen,col):
        # Compact block alphabet, separate bowls and diagonals on plate glyphs.
        paths={
        'A':'09 31 50 71 99/16 86','B':'00 60 91 93 64 04/64 95 97 79 09 00',
        'C':'91 70 20 01 08 29 79 98','D':'09 00 60 92 97 69 09',
        'E':'90 00 09 99/04 74','G':'91 70 20 01 08 29 79 98 95 65',
        'I':'20 80/50 59/29 89','K':'00 09/90 05/34 99','M':'09 00 55 90 99',
        'N':'09 00 99 90','O':'20 70 91 98 79 29 08 01 20','Q':'20 70 91 97 79 29 08 01 20/56 99',
        'S':'91 70 20 01 03 24 75 96 98 79 29 08','T':'00 90/50 59',
        'V':'00 39 59 90','W':'00 29 54 79 90','X':'00 99/09 90',
        '0':'20 70 91 98 79 29 08 01 20','1':'12 50 59 99',
        '2':'02 20 70 91 93 08 09 99','3':'00 70 91 93 64 35 75 96 98 79 09',
        '4':'70 05 06 96/70 79','5':'90 00 04 74 95 98 79 29 08',
        '6':'91 70 20 01 08 29 79 98 95 74 04','7':'00 90 39',
        '8':'20 70 91 93 74 24 03 01 20/24 05 08 29 79 98 95 74',
        '9':'95 25 04 01 20 70 91 98 79 29 08'}
        adv=width/len(text)
        for i,letter in enumerate(text):
            if letter==' ':continue
            for part in paths[letter].split('/'):
                pts=[(x+adv*(i+.118+.765*int(pt[0])/9),y+height*int(pt[1])/9) for pt in part.split()]
                self.stroke(pts,pen,col)
    def plate_art(self,city,letters,number):
        dark=(18,22,25);cream=(247,247,239)
        self.rect(5,5,1019,213,cream);self.rect(6,5,92,213,(11,54,151))
        for i in range(12):self.dot(49+25*cos(i*TAU/12),56+25*sin(i*TAU/12),3.4,(255,212,24))
        self.label('D',27,131,44,46,8,cream)
        self.label(city,110,41,250,136,18,dark)
        for y,col in ((58,(231,168,76)),(147,(208,211,212))):
            self.dot(414,y,36,dark);self.dot(414,y,32,col);self.dot(414,y,24,cream);self.dot(414,y,15,col)
            self.stroke([(407,y-7),(414,y+10),(422,y-5)],5,dark)
        self.label(letters,470,41,190,136,18,dark)
        self.label(number,691,41,300,136,18,dark)
    def emblem(self,spec):
        white=(227,234,241);black=(9,15,21);blue=(16,123,195)
        cx=148;cy=366
        self.dot(cx,cy,134,white);self.dot(cx,cy,125,black)
        if spec.name in ('coupe','sedan'):
            self.dot(cx,cy,87,white)
            yy,xx=np.ogrid[-85:86,-85:86]
            self.pixels[cy-85:cy+86,cx-85:cx+86,:3][(xx**2+yy**2<82**2)&(xx*yy>0)]=blue
            self.label('B',70,270,36,27,5,white);self.label('M',127,248,42,32,5,white)
            self.label('W',190,270,36,27,5,white)
        elif spec.name=='hatchback':
            self.stroke([(100,261),(147,359),(196,261)],18,white)
            self.stroke([(32,331),(98,454),(145,374),(198,454),(263,331)],18,white)
        elif spec.name=='van':
            for i in range(3):
                a=-pi/2+i*TAU/3
                self.stroke([(cx,cy),(cx+116*cos(a),cy+116*sin(a))],15,white)
        else:
            for i in range(4):
                x=77+47*i
                a=[(x+32*cos(t),cy+32*sin(t)) for t in seq(0,TAU,32)]
                self.stroke(a,7,white)
        token={'coupe':'M4','van':'V 250','sedan':'530','hatchback':'GTI','suv':'Q5'}[spec.name]
        self.label(token,346,264,625,83,14,(232,28,30) if spec.name=='hatchback' else white)
    def patterns(self,spec):
        # Fine hexagonal cell bevels, plus a narrow twill patch for the M roof.
        y,x=np.mgrid[530:1024,0:1024]
        period=49 if spec.name in ('suv','hatchback') else 19
        x=x/period; y=(y-530)/period*1.31
        def dist(u,v):
            a=abs((u+.5)%1-.5); b=abs((v+.866)%1.732-.866)
            return np.maximum(a,.50*a+.866*b)
        d=np.minimum(dist(x,y),dist(x+.5,y+.866))
        k=np.select([d<.385,d<.414,d<.466],[9,21,45],default=73)
        k=(k*(.68+.22*np.sin(y*7.255)+.14*np.cos(x*6.28))).astype(np.uint8)
        self.pixels[530:,:,:3]=np.stack((k,k+3,k+6),axis=2)
        y,x=np.mgrid[381:518,315:1011]
        a=(((x+y)//5)%2)*6+(((x-y)//4)%2)*4+18
        self.pixels[381:518,315:1011,:3]=np.stack([a,a+2,a+4],axis=2)

def palette(sp):
    return SimpleNamespace(
        atlas=Atlas(sp),
        paint=material('Mat_BodyPaint',sp.color,.58 if sp.name!='van' else .25,.236,.62),
        black=material('Mat_PianoBlack','151b22',.34,.246,.28),
        rubber=material('Mat_Tire','232529',.02,.69),
        lining=material('Mat_ArchLining','101215',0,.81),
        chrome=material('Mat_Brightwork','c3c9d0',.87,.22,.25),
        alloy=material('Mat_Rim','b2bbc7',.82,.247,.31),
        darkalloy=material('Mat_WheelGraphite','424955',.68,.325),
        brake=material('Mat_BrakeDisc','858b8a',.73,.383),
        caliper=material('Mat_Caliper','b02924' if sp.name in ('coupe','hatchback') else '46494e',.45,.32),
        interior=material('Mat_Upholstery','25282c',.0,.79),
        glass=material('Mat_Glass','23303c',.22,.122,.50,alpha=.78),
        mirror=material('Mat_MirrorGlass','aac3ca',.92,.085,.35),
        red=material('Mat_RubyLens','7e0914',.28,.195,.56),
        plate=material('Mat_Registration','ebefec',.18,.35),
        blue=material('Mat_EU','103e9d',.19,.32),
        head=material('Mat_Headlight_Emissive','d7eeff',.25,.19,.31,'d6ebff',3.1),
        tail=material('Mat_Taillight_Emissive','ee1a23',.18,.24,.3,'ff0b12',1.75),
        stop=material('Mat_Brake_Emissive','bb1220',.16,.23,.4,'ff070a',.42),
        amber={s:material('Mat_Blinker'+('L' if s>0 else 'R')+'_Emissive','bc5f08',.12,.23,.35,
                         'ff850a',.09) for s in (-1,1)})

def wheel_mesh(sp,m,sg):
    """Revolved sidewalls, turned rim, recessed rotor and swept, chamfered forged spokes."""
    w=Mesh(); r=sp.R; hw=sp.tire*.5; rr=sp.rim*r
    def axle(x,rad,th):
        return (sg*x,rad*cos(th),rad*sin(th))
    def revolve(profile,mat,n=40):
        rows=[[w.vert(axle(x,rad,TAU*i/n)) for i in range(n)] for x,rad in profile]
        w.grid(rows,mat,sg>0,loop=True)
    def disk(x,rad,mat,n=20):
        w.poly([axle(x,rad,TAU*i/n) for i in range(n)],mat,(sg,0,0))
    revolve([(-hw*.82,rr*.95),(-hw,rr+.024),(-hw*.98,r-.022),(-hw*.82,r-.004),
             (-hw*.55,r),(hw*.55,r),(hw*.82,r-.004),(hw,r-.026),(hw,rr+.025),
             (hw*.936,rr-.004)],m.rubber)
    w.poly([axle(-hw*.82,rr*.95,TAU*i/24) for i in range(24)],m.darkalloy,(-sg,0,0))
    revolve([(.936*hw,rr+.003),(.98*hw,rr-.002),(.976*hw,rr-.012),
             (.878*hw,rr-.017),(-.75*hw,rr-.017)],lambda i,j:m.darkalloy if i==3 else m.alloy)
    disk(-hw*.74,rr-.014,m.lining,24)
    disk(hw*.49,rr*.788,m.brake,24)
    disk(hw*.50,rr*.422,m.darkalloy)
    rot={'van':.024,'hatchback':.196,'coupe':-.045,'sedan':.048,'suv':.094}[sp.name]
    for i in range(sp.spokes):
        th=TAU*i/sp.spokes
        # Radial profile lists longitudinal depth, radius and spoke half-width.
        pts=[(.78*hw,.19*rr,.271,0),(.97*hw,.39*rr,.18,rot),(.95*hw,.63*rr,.099,rot*1.6),
             (.935*hw,.96*rr,.157 if sp.name in ('hatchback','suv') else .093,rot*2)]
        rows=[]
        for x,rad,ang,sweep in pts:
            rows.append([w.vert(axle(x+d,rad,th+sweep+ang*k)) for d,k in
                         ((-.036,-1),(-.005,-1),(0,-.68),(0,.68),(-.005,1),(-.036,1))])
        w.grid(rows,lambda a,b:m.darkalloy if b in (0,4) else m.alloy,sg<0,False)
    revolve([(.57*hw,rr*.273),(.89*hw,rr*.275),(.98*hw,rr*.224)],m.alloy,16)
    disk(hw*.981,rr*.228,m.alloy,16);disk(hw*.99,.028,m.darkalloy,12)
    for i in range(5):
        th=TAU*(i+.5)/5
        w.poly([(sg*hw*.995,.039*cos(th)+.0065*cos(j*TAU/6),.039*sin(th)+.0065*sin(j*TAU/6))
                for j in range(6)],m.lining,(sg,0,0))
    return w

class Car:
    def __init__(self,sp):
        self.s=sp
        self.m=m=palette(sp)
        self.root=empty('CarRoot')
        self.body=Mesh();self.trim=Mesh();self.cabin=Mesh();self.windows=Mesh()
        self.head=Mesh();self.tail=Mesh();self.stop=Mesh();self.turn={i:Mesh() for i in (-1,1)}
        self.w=sp.W/2;self.L=sp.L;self.mid=sp.L/2
        self.F=(sp.L-sp.B)*.5; self.R=sp.L-self.F
        self.arch=sp.R+(.054 if sp.name=='suv' else .038)
        self.van=sp.name=='van';self.suv=sp.name=='suv'
        self.short=sp.name=='hatchback'; self.sport=sp.name=='coupe'
        self.hatch=self.van or self.short or self.suv
        self.a,self.b,self.c,self.d=[x*sp.L for x in sp.cabin]
        self.belt=spline(list(zip([0,.178*sp.L,.337*sp.L,.567*sp.L,.823*sp.L,sp.L],sp.belt)))
        # Plan sections roll in sharply at the ends and pinch between the two axles.
        waist=.929 if self.sport else .966 if self.van else .949
        self.width=spline([(0,.871 if self.van else .845),(.097,.921),(.26,.957),
             (self.F,.993),(sp.L*.345,waist+.014),(sp.L*.49,waist),(sp.L*.64,waist+.021),
             (self.R,1.),(sp.L-.26,.967),(sp.L-.096,.929),(sp.L,.886 if self.hatch else .859)])
        self.sculpt=spline([(0,.864),(.048,.933),(.105,.946),(.17,.922),
                 (.37,.963),(.61,.987),(.715,.983),(.762,1.),(.82,.998),
                 (.90,.984),(.969,.946),(1.,.901)])
        self.track=self.w-sp.tire*.5-.022
        self.years=(self.F,self.R)

    def zbase(self,t):
        # Flared panel flows into a circular cut-out, then turns in under the rocker.
        r=self.arch; d=min(abs(t-a) for a in self.years)
        if d<=r+1e-6:
            return self.s.R+sqrt(max(0,r*r-d*d))
        return self.s.sill+(self.s.R-self.s.sill)*clamp(1-(d-r)/.026)

    def side_x(self,t,z):
        frac=clamp((z-self.s.sill)/(self.belt(t)-self.s.sill))
        archdist=min(abs(t-a) for a in self.years)
        dist=sqrt(archdist**2+max(0,z-self.s.R)**2)
        flare=1-ease((dist-self.arch)/.17)
        wing=exp(-((t-self.R)/.54)**2)*(.043 if self.sport or self.suv else .021)
        wing+=.016*exp(-((t-self.F)/.45)**2)
        inset=ease(min(t,self.L-t)/.48)
        # Preserve a generous radius at the corners, while drawing in the door bottoms.
        profile=mix(.98-.079*frac**8,self.sculpt(frac),inset)
        x=self.w*self.width(t)*mix(profile,1.013,flare)
        return x+wing*sin(pi*frac)**.65*(1-flare)

    def point(self,x,t,z):
        front=t<self.mid
        q=min(t,self.L-t)
        # Map bumper and lamp samples through the same rounded plan section.
        # Linear falloff keeps stations ordered right up to the wheel aperture.
        span=self.F-self.arch-.026
        if q<span:
            u=clamp(abs(x)/(self.w*self.width(t)))
            h=self.s.belt[0 if front else -1]
            k=(z-self.s.sill)/(h-self.s.sill)
            sweep=(.159*u*u+.079*u**5+.050*u**12)*(1 if front else .90)
            recess=.034+.051*(1-ease(k/.35))+.059*ease((k-.39)/.65)
            t+=(1 if front else -1)*(sweep+recess)*(1-q/span)
        return (x,t-self.mid,z)

    def sidepoint(self,sg,t,z,off=0.):
        return self.point(sg*(self.side_x(t,z)+off),t,z)
    def bonnet(self,t,f):
        # A crowned deck, twin ribs and an inset valley inside each raised wing.
        u=f/.901
        front=t<self.a
        q=min(t,self.L-t)
        v=clamp(q/(self.a if front else self.L-self.d))
        strength=sin(pi*v) if front or t>self.d else 0
        crown=.043*(1-u*u)+.014*(1-u**6)
        ribs=.024*exp(-((u-.36-.1*v)/.115)**2)-.015*exp(-((u-.64)/.071)**2)
        ribs+=.027*exp(-((u-.835)/.09)**2)
        swell=(.027+.041*strength)*(1-u*u)+strength*(ribs if front else .018*u)
        z=self.belt(t)+((crown*.51+swell)*ease(q/.22) if u<.99999 else 0.)
        return self.point(self.w*self.width(t)*f,t,z)

    def samples(self):
        s=self.s
        samples=[0,.019,.050,.107,.19,.262,.354,.430,self.L-.430,self.L-.354,self.L-.262,self.L-.19,self.L-.107,self.L-.050,self.L-.019,self.L]
        for a in self.years:
            samples.extend([a-self.arch-.026,a+self.arch+.026])
            samples.extend([a+self.arch*cos(pi*j/21) for j in range(22)])
        samples+=seq(self.F+self.arch+.105,self.R-self.arch-.105,11)
        for t in (self.a,self.d):
            if min(abs(t-q) for q in samples)>.023: samples.append(t)
        return sorted(set(round(t,8) for t in samples))
    def panel_rows(self,t):
        base=self.zbase(t); h=self.belt(t)
        # Use near-constant feature heights above wheel cutouts; pack remaining rows into the flare.
        want=(0.,.048,.105,.17,.35,.56,.708,.762,.82,.9,.969,1.)
        return [mix(base,h,.25*f+.75*max(0,(mix(self.s.sill,h,f)-base)/(h-base))) for f in want]

    def shell(self):
        s,m=self.s,self.m
        ts=self.samples()
        qtop=[.864,.796,.742,.661,.578,.505,.401,.307,.18,0.]
        for sg in (-1,1):
            rows=[]
            for t in ts:
                side=[self.sidepoint(sg,t,z) for z in self.panel_rows(t)]
                roof=[self.bonnet(t,f) for f in qtop]
                rows.append(side+[(sg*x,y,z) for x,y,z in roof])
            def surf(i,j):
                t=(ts[i]+ts[i+1])*.5
                if j>=13 and self.a+.055<t<self.d-.055: return m.interior
                if self.suv and j==0:return m.black
                return m.paint
            self.body.patch(rows,surf,sg<0)
            # Inward return and dark tub. The outer tyre is fully exposed in the aperture.
            for axle in self.years:
                cut=[v for v in ts if abs(v-axle)<=self.arch+.02601]
                band=[];tub=[];flares=[]
                for t in cut:
                    z=self.zbase(t)
                    x=self.side_x(t,z)
                    band.append([(sg*x,t-self.mid,z),(sg*(x-.011),t-self.mid,z-.012),
                                 (sg*(self.track-s.tire*.56),t-self.mid,z-.012)])
                    tub.append([(sg*(self.track-s.tire*.56),t-self.mid,s.sill-.003),
                                (sg*(self.track-s.tire*.56),t-self.mid,z-.012)])
                    v=V((t-axle,max(z-s.R,0.))).normalized()
                    flares.append([self.sidepoint(sg,t+v.x*width,z+v.y*width,out)
                            for width,out in ((0,.0015),(.012,.006),(.036 if self.suv else .022,.002))])
                self.trim.patch(band,m.lining,sg>0)
                self.trim.patch(tub,m.lining,sg<0)
                self.body.patch(flares,m.black if self.suv or self.van else m.paint,sg<0)
            rocker=[]
            for t in seq(self.F+self.arch+.035,self.R-self.arch-.035,6):
                rocker.append([self.sidepoint(sg,t,s.sill+h,x) for h,x in
                              [(.001,.007),(.021,.013),(.045,.009),(.058,.002)]])
            self.trim.patch(rocker,lambda i,j:m.chrome if j==2 and not self.sport else m.black,sg<0)
            # Bonnet joints follow the rolled character line.
            for start,end in [(0,self.a-.06)]+([] if self.hatch else [(self.d+.018,self.L)]):
                strip=[]
                for t in sorted(set(seq(start,end,18)+[t for t in ts if start<t<end])):
                    edge=[]
                    for f in (.657,.665):
                        x,y,z=self.bonnet(t,f);edge.append((sg*x,y,z+.003))
                    strip.append(edge)
                self.trim.patch(strip,m.black,sg>0)
        for front in (True,False):
            t=0. if front else self.L
            rowz=self.panel_rows(t)
            xs=[-1.]+[-x/.901 for x in qtop]+[x/.901 for x in qtop[-2::-1]]+[1.]
            cap=[]
            for j,z in enumerate(rowz):
                if j==len(rowz)-1:
                    points=[self.bonnet(t,abs(f)*.901) for f in xs]
                    cap.append([(copysign(x,f),y,h) for (x,y,h),f in zip(points,xs)])
                else:
                    cap.append([self.point(f*self.side_x(t,z),t,z) for f in xs])
            self.body.patch(cap,m.paint,front)
        self.trim.box((0,0,s.sill+.022),((self.track-s.tire*.56)*2,s.L-.82,.059),m.lining)
        # Close the shoulder under the front/rear overhangs, between the tyres and below the sills.
        for a,b in [(0,self.F-self.arch-.026),(self.F+self.arch+.026,self.R-self.arch-.026),
                    (self.R+self.arch+.026,self.L)]:
            ts2=[t for t in ts if a-.0001<=t<=b+.0001]
            underside=[]
            for t in ts2:
                w=self.side_x(t,s.sill)
                underside.append([self.point(w*f,t,s.sill) for f in (-1,-.8,0,.8,1)])
            self.trim.patch(underside,m.lining)

    def greenhouse(self):
        s,m=self.s,self.m
        a,b,c,d=self.a,self.b,self.c,self.d
        p=[mix(a,d,v) for v in s.posts]
        skin=BVHTree.FromPolygons(self.body.verts,self.body.faces)
        def on_skin(sg,t,z):
            hit=skin.ray_cast((sg*1.4,t-self.mid,z),(-sg,0,0))[0]
            if hit is None:return self.sidepoint(sg,t,z,.005)
            return (hit.x+sg*.004,hit.y,hit.z)
        def rise(t):
            u=clamp(min((t-a)/(b-a),(d-t)/(d-c)))
            return (u-.5*max(0,u-.41)**2/.59)/.705
        def rail(t):
            r=rise(t)
            crown=(.012 if self.sport else .031)*min(1,((t-(b+c)*.5)/((c-b)*.5))**2)
            end=mix(s.H-.073,s.H-.073-min(.032,crown),.41 if self.van else 1.)
            top=mix(self.belt(t)-.021,end,r)
            width=self.w*mix(.89*self.width(t),s.roof_width,r**1.17)
            return width,top
        def cap(t,u):
            w,h=rail(t)
            r=rise(t)
            bow=-s.rake*(1-ease((t-a)/(b-a)))+.78*s.rake*ease((t-c)/(d-c))
            y=t+bow*(1-u*u)
            z=h+(.041*(1-u*u)+.032*(1-u**8))*(.72+.28*r)
            return self.point(w*u,y,z)
        def side(sg,t,z,off=0.):
            width,top=rail(t)
            low=self.belt(t)-.032
            v=clamp((z-low)/max(.001,top-low))
            x=mix(.907*self.width(t)*self.w,width,v)+.041*sin(pi*v)*rise(t)
            return self.point(sg*(x+off),t,z)
        def margins(t):
            u=(t-a)/(d-a)
            end={'sedan':.804,'coupe':.818,'suv':.866,'van':.938,'hatchback':.848}[s.name]
            riseback=ease((t/self.L-end+.12)/.12)
            low=self.belt(t)+.017+(.015 if self.van else .065 if self.sport or self.short else .032)*riseback
            top=rail(t)[1]-(.068 if self.van else .052)-(.076 if self.sport else .035)*riseback
            kink=ease((t/self.L-end+.027)/.027)
            low+=kink*(.097 if s.name=='sedan' else .023 if self.van else .049)
            top-=kink*(.021 if self.van else .044)
            if t/end>self.L:return low,low
            return low,top
        # Compare both rails with the shoulder crease in the same transverse section.
        station=(b+c)*.5
        shoulder=self.side_x(station,mix(s.sill,self.belt(station),.762))
        for part,width in [('roof',rail(station)[0]),('glass',side(1,station,margins(station)[1])[0])]:
            narrowing=1-width/shoulder
            print(s.name,part,'narrowing %.2f%%'%(100*narrowing),flush=True)
            assert .22<=narrowing<=.32,(s.name,part,narrowing)
        good=[t for t in seq(a,d,512) if margins(t)[1]-margins(t)[0]>.043]
        left,right=good[0],good[-1]
        bands=[(v-(.057 if self.van else .045),v+(.057 if self.van else .045)) for v in p]
        special=[left,left+.035,right-.052,right]+[v for pair in bands for v in pair]
        ts=[a,b,c,d,(b+c)/2]+[mix(a,b,f) for f in (.065,.091,.29,.54,.71,.79,.86,.917,.956)]
        ts+=[mix(d,c,f) for f in (.092,.124,.315,.508,.653,.757,.847,.9,.949)]
        ts+=seq(b,c,8)[1:-1]
        ts=sorted({round(v,7) for v in ts if min(abs(v-w) for w in special)>.011}|set(special))
        # The outer rails, dark ceramic frit, raked front/rear glazing and roof share vertices.
        qs=[-1,-.975,-.925,-.903,-.855,-.732,-.51,-.265,0,.265,.51,.732,.855,.903,.925,.975,1]
        def roofmat(i,j):
            t=(ts[i]+ts[i+1])/2
            q=abs((qs[j]+qs[j+1])/2)
            front=t<b
            u=(t-a)/(b-a) if front else (d-t)/(d-c)
            start,end=(.091,.917) if front else (.124,.90)
            if self.sport and b<=t<=c and q<.925:return m.black
            if q>.925 or not (start-.031<u<end+.041):return m.paint
            if q>.903 or u<start or u>end:return m.black
            return m.glass
        self.windows.patch([[cap(t,u) for u in qs] for t in ts],roofmat,True)
        for sg in (-1,1):
            rows=[]
            for t in ts:
                z0=self.belt(t)-.032
                z1=rail(t)[1]
                lo,hi=margins(t)
                if left<=t<=right:
                    taper=max(1-clamp((t-left)/.035),1-clamp((right-t)/.052))
                    lo+=.006*taper;hi-=.011*taper
                    zs=[z0,lo-.012,lo,lo+.011,(lo+hi)*.5,hi-.009,hi,hi+.012,z1]
                else: zs=seq(z0,z1,8)
                rows.append([side(sg,t,z) for z in zs])
            def pane(i,j):
                t=(ts[i]+ts[i+1])*.5
                if t<left or t>right or j in (0,7):return m.paint
                if j in (1,6):
                    return m.chrome if not self.short and not self.van else m.black
                if j in (2,5) or any(x<t<y for x,y in bands): return m.black
                return m.glass
            self.windows.patch(rows,pane,sg<0)
            # Trim around the leading and trailing points of the side window.
            for t in (left,right):
                lo,hi=margins(t)
                self.trim.rod(side(sg,t,lo-.009,.002),side(sg,t,hi+.012,.002),.007,.007,
                              m.black if self.short or self.van else m.chrome,5,caps=False)
            # Thin recessed shut lines use the same cross-section as the bodysides.
            aft=min(self.R-self.arch-.068,p[0]+(.84 if not self.van else 1.09))
            front=self.F+self.arch+.093
            cuts=[(front,front-.016),(p[0],p[0]-.038)]
            if not self.sport:cuts.append((p[-1] if self.van else self.R-.073,aft))
            for t_top,t_base in cuts:
                seam=[]
                for f in seq(0,1,29):
                    t=mix(t_base,t_top,ease((f-.08)/.75))
                    z=max(self.zbase(t)+.012,mix(self.s.sill+.059,self.belt(t)-.001,f))
                    seam.append([on_skin(sg,t+j,z) for j in (-.0032,.0032)])
                self.trim.patch(seam,m.lining,sg>0)
            # Flush pulls with a black reveal and a bright return.
            pulls=[p[0]-.148]
            if not self.sport:pulls+=[p[0]+.15 if self.van else min(self.R-.305,p[-1]-.17)]
            for v in pulls:
                z=self.belt(v)-.105
                x=self.side_x(v,z)
                self.trim.blob((sg*(x+.003),v-self.mid,z),(.009,.093,.019),m.black,8,4)
                self.body.blob((sg*(x+.013),v-self.mid,z+.005),(.014,.083,.012),
                               m.chrome if self.suv or s.name=='sedan' else m.paint,8,4)
            if self.van:
                for z in (s.sill+.21,.88):
                    # The lower rub strip stops before the rear wheel opening.
                    finish=aft-.042 if z<s.R+self.arch else self.L-.58
                    self.trim.patch([[on_skin(sg,t,z+j) for j in (-.012,.012)]
                                   for t in seq(p[0]+.085,finish,30)],m.black,sg<0)
            if self.suv:
                path=[(sg*cap(t,.937)[0],t-self.mid,cap(t,.937)[2]+lift) for t,lift in
                      ((b-.026,0.),(b+.114,.026),(mix(b,c,.35),.020),(mix(b,c,.65),.020),(c-.117,.025),(c+.03,-.003))]
                self.trim.tube(path,.016,m.chrome,n=6)
            self.mirror(sg,left+.149)
        # High-level brake light fitted to the plane of the back window.
        t=mix(d,c,.82 if self.hatch else .223)
        self.stop.patch([[(x,y+.005,z+.004) for x,y,z in (cap(t+j,u) for j in (-.014,.014))]
                         for u in seq(-.265,.265,6)],m.stop)
        if self.short or self.suv:
            # Roof lip with dark underside above the raked tailgate.
            rows=[]
            for u in seq(-1.,1.,12):
                x,y,z=cap(c+.027,u)
                rows.append([(x,y,z-.021),(x,y+.159,z-.047),(x,y+.17,z-.021),
                             (x,y+.139,z-.011),(x,y-.057,z+.003)])
            self.body.patch(rows,lambda i,j:m.black if j==0 else m.paint,True)
        self.interior(p)

    def mirror(self,sg,t):
        m=self.m
        z=self.belt(t)+(.133 if self.van else .088)
        x=self.w+(.031 if self.van else -.001 if self.suv else -.018)
        y=t-self.mid
        self.trim.rod((sg*(self.w*.808),y-.047,z-.063),(sg*(x-.006),y,z-.014),.036,.023,m.black,8)
        h=.108 if self.van else .067
        self.trim.blob((sg*x,y,z),(.112,.071,h),m.black,12,6)
        self.body.blob((sg*x,y-.014,z+.014),(.112,.066,h*.84),m.paint,12,6)
        self.trim.blob((sg*x,y+.05,z),(.094,.024,h*.827),m.mirror,10,5)
        self.turn[sg].tube([(sg*(x+.108*cos(a)),y-.074*sin(a)-.01,z+.002)
                          for a in seq(.08,1.39,5)],.0055,m.amber[sg],4)

    def interior(self,p):
        m=self.m
        w=.79*self.w; a=self.a; b=self.b
        self.cabin.box((0,a+.18-self.mid,self.belt(a)+.001),(w*2,.307,.068),m.interior)
        for sg in (-1,1):
            for k,t in enumerate((p[0]-.23,p[-1]-.36 if len(p)>1 else self.c+.064)):
                if k and self.sport:continue
                z=self.belt(t)+.039
                x=sg*self.w*.429
                self.cabin.blob((x,t-self.mid,z),(.217,.097,.27),m.interior,8,5,tilt=-.19)
                self.cabin.blob((x,t-self.mid+.051,z+.228),(.139,.077,.109),m.interior,8,5)
        self.cabin.tube([(self.w*.425+.164*cos(t),a+.531-self.mid+.045*sin(t),
                          self.belt(a)+.057+.15*sin(t)) for t in seq(0,TAU,14)[:-1]],.018,m.black,5,closed=True)
        if not self.hatch:
            self.cabin.box((0,self.d-self.mid-.245,self.belt(self.d)),(w*1.93,.38,.067),m.interior)

    def fascia(self,front):
        """End panels in local view coordinates. Wrap each element over the bumper skin.
        Deep features have intermediate rows so a grille never cuts through the fascia."""
        s,m=self.s,self.m
        A=m.atlas;spec=s.name
        out=-1 if front else 1
        end=0. if front else self.L
        w=self.w*self.width(end)
        lip=self.belt(end);sill=s.sill
        inst=s.name=='sedan'
        def at(q,z,depth):
            x,y,h=self.point(q*w,end,z)
            return (x,y+out*depth,h)
        def face(obj,mat,lines,dep,sg=1,uv=None,normal=False,steps=None):
            n=steps or max(1,int(max(hi-lo for q,lo,hi in lines)/.085+.86))
            rows=[]
            for q,lo,hi in lines:
                row=[]
                for k in range(n+1):
                    h=mix(lo,hi,k/n)
                    tex=None if uv is None else uv(sg*q,h)
                    row.append(obj.vert(at(q*sg,h,dep),uv=tex))
                rows.append(row)
            obj.grid(rows,mat,(sg<0)==front)
        def band(mat,lines,dep,sg=1,obj=None,steps=None):
            face(obj or self.trim,mat,lines,dep,sg,steps=steps)
        def housing(lines,sg,depth,finish=None):
            edge=[(q,z) for q,z,h in lines]+[(q,h) for q,z,h in reversed(lines)]
            self.trim.patch([[at(sg*q,z,d) for d in (-.006,depth)] for q,z in edge],
                            m.black,flip=(sg<0)==front,loop=True)
            band(finish or m.black,lines,depth,sg)
        def mirror(lines):
            return [(-u,z0,z1) for u,z0,z1 in lines[:0:-1]]+lines
        def line(mat,coords,dep,thick,sg=1,obj=None):
            # Perpendicular offset also works on the vertical legs of DRLs and trim.
            pts=[V((u*w,z)) for u,z in coords]
            rows=[]
            for i,p in enumerate(pts):
                v=(pts[min(len(pts)-1,i+1)]-pts[max(0,i-1)]).normalized()
                n=V((-v.y,v.x))*(thick*.5)
                rows.append([at(sg*q.x/w,q.y,dep) for q in [p-n,p+n]])
            (obj or self.trim).patch(rows,mat,(sg<0)==front)
        def symline(mat,coords,dep,thick,obj=None):
            line(mat,[(-q,z) for q,z in coords[:0:-1]]+coords,dep,thick,1,obj)
        def inset(lines,pad):
            mid=(lines[-1][0]+lines[0][0])/2
            low=min(k[1] for k in lines);high=max(k[2] for k in lines)
            h=(low+high)/2
            return [(mix(mid,x,1-2*pad/((lines[-1][0]-lines[0][0])*w)),
                   mix(h,l,1-2*pad/(high-low)),mix(h,r,1-2*pad/(high-low))) for x,l,r in lines]
        def pattern(lines,dep,sg=1,full=False):
            xl=lines[0][0];xr=lines[-1][0];lo=min(x[1] for x in lines);hi=max(x[2] for x in lines)
            def uv(x,z):
                u=(sg*x-xl)/(xr-xl)
                return A.uv(A.mesh,u,1-(z-lo)/(hi-lo))
            face(self.trim,A.mat,lines,dep,sg,uv)
        def oval(obj,mat,q,z,rx,rz,dep,n=16,annulus=0):
            rows=[]
            if annulus:
                for a in seq(0,TAU,n)[:-1]:
                    rows.append([at(q+(rx-d)*cos(a)/w,z+(rz-d)*sin(a),dep) for d in (0,annulus)])
                # CCW tangent x inward radial points toward the viewer (front).
                obj.patch(rows+[rows[0]],mat,not front)
            else:
                obj.poly([at(q+rx*cos(a)/w,z+rz*sin(a),dep) for a in seq(0,TAU,n)[:-1]],mat,(0,out,0))
        def logo(q,z,r,dep=.029):
            if self.suv:
                for k in range(4):
                    oval(self.trim,m.chrome,q+(k-1.5)*1.59*r/w,z,r,r,dep+.00054*k,24,r*.16)
                return
            if self.van:
                oval(self.trim,m.black,q,z,r,r,dep,32)
                oval(self.trim,m.chrome,q,z,r,r,dep+.002,32,.008 if front else .005)
                for k in range(3):
                    ang=pi/2+TAU*k/3
                    self.trim.poly([at(q+d*r*cos(ang+t)/w,z+d*r*sin(ang+t),dep+.004)
                        for d,t in [(.168,-1.05),(.986,0),(.168,1.05),(0,0)]],m.chrome,(0,out,0))
                return
            n=28
            centre=self.trim.vert(at(q,z,dep+.004),uv=A.uv(A.badge,.5,.5))
            ring=[self.trim.vert(at(q+r*cos(a)/w,z+r*sin(a),dep+.002),
                    uv=A.uv(A.badge,.5+.492*cos(a),.5-.492*sin(a))) for a in seq(0,TAU,n)[:-1]]
            for j in range(n):
                self.trim.face([centre,ring[j],ring[(j+1)%n]],A.mat,True,not front)
            oval(self.trim,m.chrome,q,z,r+.003,r+.003,dep+.001,28,.004)
        def lettering(x,z,width,height,dep):
            # Chromed tailgate badging drawn in raised strokes, without a rectangular decal.
            labels={'sedan':'530','suv':'Q5','coupe':'M4','van':'V250','hatchback':'GTI'}
            glyph={'5':'20 00 02 22 24 04','3':'00 20 24 04/02 22','0':'00 20 24 04 00',
                   'Q':'00 20 24 04 00/13 24','M':'04 00 12 20 24','4':'00 03 23/20 24',
                   'V':'00 14 20','2':'00 20 22 02 04 24','G':'20 00 04 24 22 12',
                   'T':'00 20/10 14','I':'10 14'}
            word=labels[spec];adv=width/len(word)
            for j,ch in enumerate(word):
                for code in glyph[ch].split('/'):
                    points=[((x+(j-len(word)*.5+.1+.402*int(p[0]))*adv)/w,z+(.5-.25*int(p[1]))*height)
                            for p in code.split()]
                    line(m.red if self.short else m.chrome,points,dep,.0047)
        def euro(z):
            # Place the front/rear face at the bumper envelope, not in the grille.
            self.trim.box((0,out*(self.mid-.037),z),(.546,.069,.132),m.black)
            rows=[]
            for i in (0,1):
                rows.append([self.trim.vert((out*(.5-i)*.518,out*self.mid,z+(.5-j)*.109),
                            uv=A.uv(A.plate,i,j)) for j in (0,1)])
            self.trim.grid(rows,A.mat,True)
        # Slim front splitter and the rear skirt.
        if front:
            band(m.black,mirror([(0,sill-.004,sill+.043),(.39,sill-.004,sill+.049),
               (.575,sill-.003,sill+.067),(.707,sill+.002,sill+.052),(.849,sill+.019,sill+.063),
               (.911,sill+.034,sill+.046)]),.012)
            if self.suv or self.short:
                symline(m.chrome,[(0,sill+.037),(.403,sill+.037),(.599,sill+.059),(.865,sill+.037)],.021,.013)
            if inst or self.sport:
                # G30 has shallow, chrome-edged kidneys with vertical vanes. G82's
                # are tall, sculpted and carry horizontal double slats.
                if inst:
                    kidneys=[(.008,.574,.673),(.021,.532,.7),(.076,.516,.706),(.229,.516,.706),
                             (.354,.52,.693),(.426,.551,.676),(.454,.601,.656),(.457,.617,.642)]
                else:
                    kidneys=[(.01,.264,.581),(.025,.199,.638),(.065,.169,.675),(.191,.168,.68),
                             (.291,.176,.674),(.346,.213,.651),(.383,.321,.603),(.392,.401,.526)]
                for sg in (-1,1):
                    housing(kidneys,sg,.009,m.chrome if inst else m.black)
                    inside=inset(kidneys,.014 if inst else .011)
                    pattern(inside,.016,sg)
                    if inst:
                        for j in range(9):
                            u=.051+j*.043
                            z0=.532+.041*(j/8)**6; z1=.692-.033*(j/8)**4
                            line(m.black,[(u,z0),(u+.003,(z0+z1)/2),(u+.006,z1)],.022,.014,sg)
                            line(m.chrome,[(u-.003,z0),(u+.003,z1)],.024,.0028,sg)
                    else:
                        for j in range(10):
                            z=.205+j*.047
                            u=.368-.065*(abs(z-.448)/.256)**3
                            line(m.darkalloy,[(.037,z),(.187,z+.003),(u,z+.011)],.022,.016,sg)
                            line(m.black,[(.037,z-.003),(.187,z),(u,z+.008)],.024,.007,sg)
                if inst:
                    centre=mirror([(0,.187,.326),(.339,.195,.325),(.498,.223,.306),(.542,.26,.297)])
                    pattern(centre,.015)
                logo(0,lip-.010,.035,.026)
                euro(.414 if inst else .369)
            elif self.suv:
                octagon=mirror([(0,.307,.874),(.246,.307,.868),(.428,.323,.854),
                                (.504,.391,.839),(.564,.533,.786),(.596,.602,.742)])
                housing(octagon,1,.009,m.chrome)
                pattern(inset(octagon,.021),.016)
                for z in seq(.395,.811,6):
                    side=.46+.081*sin((z-.395)*pi/.425)
                    symline(m.darkalloy,[(0,z),(.236,z+.002),(side,z+.008)],.020,.0065)
                logo(0,.736,.047,.029)
                euro(.49)
            elif self.short:
                bar=mirror([(0,.513,.658),(.297,.538,.65),(.483,.564,.65),(.657,.596,.657),(.844,.630,.664)])
                band(m.black,bar,.010)
                symline(m.red,[(0,.649),(.285,.643),(.53,.65),(.79,.66),(.919,.668)],.021,.015)
                symline(m.chrome,[(0,.623),(.292,.618),(.486,.624)],.020,.009)
                intake=mirror([(0,.168,.414),(.338,.174,.417),(.562,.178,.426),
                        (.729,.183,.451),(.791,.217,.421),(.839,.249,.338),(.844,.275,.296)])
                band(m.black,intake,.008)
                pattern(inset(intake,.019),.016)
                logo(0,.593,.072)
                lettering(-.288,.585,.103,.027,.022)
                euro(.445)
            else:
                grille=mirror([(0,.464,.77),(.21,.478,.765),(.425,.503,.757),
                         (.522,.547,.749),(.59,.641,.732),(.594,.68,.713)])
                band(m.chrome,grille,.008)
                pattern(inset(grille,.016),.014)
                for z in (.565,.663):
                    symline(m.chrome,[(0,z),(.266,z+.004),(.464,z+.011),(.533,z+.018)],.024,.026)
                    symline(m.darkalloy,[(0,z-.014),(.287,z-.011),(.512,z+.001)],.025,.006)
                logo(0,.62,.121,.029)
                band(m.lining,mirror([(0,.211,.334),(.39,.218,.338),(.533,.259,.32)]),.015)
                euro(.393)
            for sg in (-1,1):
                # The break in the lower air inlets and the light guides are specific
                # to each generation, as are their elevations, sweep and reflectors.
                if inst:
                    duct=[(.592,.261,.343),(.639,.21,.38),(.803,.215,.381),(.874,.243,.352),(.89,.291,.335)]
                    band(m.black,duct,.012,sg)
                    for k in range(3):
                        z=.246+.042*k
                        line(m.darkalloy,[(.65,z),(.757,z+.004),(.872,z+.009)],.02,.013,sg)
                    line(m.chrome,[(.631,.351),(.771,.36),(.858,.352)],.024,.01,sg)
                    lamp=[(.435,.584,.633),(.492,.568,.661),(.593,.557,.673),
                          (.744,.564,.679),(.859,.594,.691),(.935,.649,.696),(.965,.684,.689)]
                    blade=[(.463,.639),(.596,.663),(.775,.672),(.922,.685)]
                    beam=[(.584,.621),(.735,.627)]
                elif self.sport:
                    duct=[(.401,.225,.341),(.457,.168,.375),(.627,.153,.359),
                          (.745,.167,.322),(.82,.211,.275)]
                    band(m.black,duct,.009,sg)
                    pattern(inset(duct,.012),.015,sg)
                    line(m.black,[(.823,.218),(.857,.342),(.878,.434),(.914,.484)],.016,.029,sg)
                    line(m.black,[(.41,.35),(.628,.361),(.751,.332),(.842,.286)],.02,.016,sg)
                    lamp=[(.405,.535,.575),(.462,.518,.614),(.623,.519,.637),(.754,.542,.651),
                          (.877,.592,.661),(.935,.640,.667),(.958,.655,.662)]
                    blade=[(.451,.55),(.51,.546),(.527,.562),(.584,.545),(.683,.566),(.744,.584),(.806,.601)]
                    beam=[(.558,.595),(.713,.61)]
                elif self.suv:
                    duct=[(.598,.402,.517),(.657,.295,.582),(.791,.288,.596),
                          (.871,.354,.576),(.894,.395,.505)]
                    band(m.chrome,duct,.009,sg);band(m.black,inset(duct,.021),.016,sg)
                    for k in range(3):
                        z=.36+.072*k
                        line(m.darkalloy,[(.662,z),(.759,z),(.84,z+.022)],.021,.012,sg)
                    line(m.chrome,[(.683,.313),(.70,.491),(.727,.54),(.823,.547)],.024,.017,sg)
                    lamp=[(.553,.757,.807),(.6,.717,.84),(.697,.708,.849),
                          (.801,.718,.855),(.904,.787,.87),(.947,.835,.87)]
                    blade=[(.585,.816),(.697,.824),(.783,.83),(.817,.798),(.882,.805),(.924,.843)]
                    beam=[(.681,.773),(.788,.776)]
                elif self.short:
                    for x,z in [(.611,.32),(.679,.354),(.747,.32),(.679,.281),(.611,.247)]:
                        oval(self.head,m.head,sg*x,z,.012,.009,.024,8)
                    line(m.black,[(.498,.42),(.679,.459),(.787,.486),(.859,.462),(.906,.361),(.928,.27)],.016,.026,sg)
                    lamp=[(.47,.568,.626),(.546,.537,.64),(.636,.535,.646),(.671,.555,.651),
                          (.727,.54,.656),(.824,.559,.661),(.927,.626,.671),(.971,.659,.67)]
                    blade=[(.497,.58),(.561,.554),(.62,.554),(.667,.572),(.733,.558),(.812,.575),(.890,.616)]
                    beam=[(.586,.594),(.758,.611)]
                else:
                    duct=[(.601,.246,.285),(.659,.211,.313),(.808,.21,.353),(.879,.228,.308),(.886,.282,.293)]
                    band(m.black,duct,.012,sg)
                    for k in (0,1):
                        z=.242+k*.041
                        line(m.darkalloy,[(.657,z),(.781,z+.012),(.86,z+.016)],.021,.008,sg)
                    lamp=[(.577,.536,.665),(.629,.534,.739),(.742,.566,.757),(.824,.606,.778),
                          (.892,.667,.791),(.936,.74,.811),(.957,.785,.816)]
                    blade=[(.609,.636),(.651,.709),(.751,.732),(.837,.753),(.913,.781)]
                    beam=[(.69,.633),(.812,.686)]
                housing(lamp,sg,.011)
                line(m.chrome,[(u,b+.006) for u,b,h in lamp],.016,.009,sg)
                for j,(u,z) in enumerate(beam):
                    rad=.031 if not self.van else .043
                    oval(self.trim,m.chrome,sg*u,z,rad+.009,rad,.018,12,.0065)
                    oval(self.trim,m.mirror,sg*u,z,rad-.002,rad-.009,.021,12)
                    oval(self.head,m.head,sg*u,z,rad*.51,rad*.396,.024,10)
                    if inst:
                        line(m.head,[(u-.053,z+.002),(u-.037,z-.034),(u-.018,z-.045),
                             (u+.038,z-.041),(u+.057,z-.012)],.026,.010,sg,self.head)
                    if self.sport:
                        line(m.head,[(u-.036,z+.011),(u-.021,z-.022),(u+.029,z-.022)],.026,.01,sg,self.head)
                line(m.head,blade,.025,.010 if inst else .014,sg,self.head)
                u,z,h=lamp[-2]
                line(m.amber[sg],[(u-.06,z+.001),(u-.015,z+.024),(u,h-.013)],.025,.013,sg,self.turn[sg])
        else:
            # Rear deck, lamps and lower valance. Bands wrap onto quarter panels.
            platez={'sedan':.696,'suv':.757,'coupe':.669,'hatchback':.425,'van':.722}[spec]
            badgez={'sedan':.864,'suv':.983,'coupe':.862,'hatchback':.821,'van':.928}[spec]
            br={'sedan':.042,'suv':.036,'coupe':.041,'hatchback':.063,'van':.053}[spec]
            logo(0,badgez,br,.024)
            euro(platez)
            lettering({'sedan':-.543,'suv':.481,'hatchback':0,'coupe':-.409,'van':.543}[spec],
                     {'sedan':.875,'suv':.694,'hatchback':.726,'coupe':.872,'van':.829}[spec],
                     .153 if self.van else .107,.032,.021)
            # Stamped plate recess, chrome lip, trunk shut line and lower bumper edge.
            if not self.short:
                recess=mirror([(0,platez-.082,platez+.087),(.249,platez-.081,platez+.086),
                          (.329,platez-.078,platez+.079),(.373,platez+.018,platez+.071)])
                band(m.black if self.sport else m.paint,recess,.008)
                symline(m.chrome if self.van or self.suv else m.black,[(0,platez+.089),
                        (.254,platez+.086),(.385,platez+.073)],.016,.009)
            y1=.56 if inst or self.sport else .523 if self.short else .604 if self.suv else .42
            symline(m.black,[(0,y1),(.356,y1+.003),(.554,y1+.014),(.632,y1+.023),
                    (.692,y1+.068),(.749,y1+.195),(.854,lip-.035)],.012,.0057)
            if self.suv:
                symline(m.chrome,[(0,.876),(.387,.877),(.63,.878),(.844,.885)],.021,.015)
            if self.short or self.suv or self.van:
                # Rear wiper just above the lower edge of the backlight.
                z=lip-.037
                self.trim.rod(at(-.051,z,.018),at(.329,z+.018,.018),.009,.007,m.black,6)
            if self.sport:
                symline(m.black,[(0,lip-.011),(.357,lip-.014),(.651,lip-.021),(.794,lip-.042)],.024,.023)
            for sg in (-1,1):
                if inst:
                    path=[(.347,.709,.794),(.421,.695,.824),(.595,.69,.838),(.659,.706,.872),
                        (.817,.733,.882),(.899,.762,.889),(.946,.817,.883)]
                    glow=[(.372,.737),(.497,.734),(.604,.729),(.697,.751),(.826,.767),(.911,.818)]
                    upper=[(.399,.786),(.614,.809),(.676,.843),(.832,.854),(.928,.853)]
                    stop=[(.644,.79),(.757,.802),(.881,.829)]
                    turn=[(.431,.762),(.583,.768),(.644,.774)]
                elif self.suv:
                    path=[(.401,.879,.91),(.469,.868,.977),(.584,.854,.997),(.751,.854,1.011),
                         (.84,.827,1.018),(.918,.92,1.02),(.947,.965,1.013)]
                    glow=[(.463,.90),(.523,.886),(.693,.89),(.811,.878),(.885,.958)]
                    upper=[(.496,.943),(.658,.968),(.814,.974),(.914,.997)]
                    stop=[(.644,.921),(.761,.937),(.843,.942)]
                    turn=[(.495,.928),(.675,.937)]
                    line(m.red,[(.416,.551),(.649,.561),(.793,.564),(.899,.553)],.022,.039,sg)
                    line(m.stop,[(.549,.552),(.793,.556)],.024,.016,sg,self.stop)
                elif self.short:
                    path=[(.367,.795,.823),(.418,.761,.851),(.564,.746,.861),(.708,.74,.876),
                          (.805,.726,.887),(.938,.825,.891)]
                    glow=[(.393,.81),(.47,.788),(.576,.783),(.628,.789),(.708,.782),(.78,.757),(.906,.834)]
                    upper=[(.416,.831),(.595,.837),(.816,.854),(.912,.86)]
                    stop=[(.69,.815),(.797,.807),(.877,.828)]
                    turn=[(.465,.802),(.579,.799),(.636,.81)]
                    line(m.black,[(.555,.51),(.753,.513),(.882,.525)],.016,.019,sg)
                elif self.sport:
                    path=[(.321,.782,.82),(.375,.753,.838),(.523,.742,.853),(.686,.708,.855),
                          (.795,.74,.867),(.893,.795,.871),(.936,.844,.872)]
                    glow=[(.343,.798),(.452,.798),(.521,.792),(.649,.747),(.722,.746),(.818,.782),(.903,.842)]
                    upper=[(.356,.819),(.558,.830),(.728,.831),(.907,.86)]
                    stop=[(.551,.813),(.695,.783),(.806,.81)]
                    turn=[(.447,.806),(.602,.79),(.718,.771)]
                    line(m.black,[(.811,.294),(.83,.511),(.862,.632)],.013,.032,sg)
                    line(m.red,[(.823,.317),(.846,.519)],.017,.014,sg)
                else:
                    path=[(.774,.78,.932),(.798,.74,1.041),(.857,.739,1.064),(.911,.747,1.055),
                          (.94,.802,1.028)]
                    glow=[(.803,.801),(.812,.994),(.871,1.016),(.91,.992),(.919,.849)]
                    upper=[(.802,.778),(.875,.771),(.927,.795)]
                    stop=[(.845,.862),(.849,.988)]
                    turn=[(.8,.833),(.915,.832)]
                housing(path,sg,.009)
                band(m.red,inset(path,.007),.014,sg)
                line(m.tail,glow,.022,.020,sg,self.tail)
                line(m.tail,upper,.022,.012,sg,self.tail)
                line(m.stop,stop,.024,.026,sg,self.stop)
                line(m.amber[sg],turn,.023,.012,sg,self.turn[sg])
                if not self.van:
                    q,z=glow[1]
                    line(m.mirror,[(q-.042,z+.018),(q+.038,z+.012)],.025,.009,sg)
                # Rear valance and exhaust geometry.
                if self.van:
                    line(m.red,[(.636,.246),(.831,.252)],.022,.023,sg)
                elif not self.suv and not self.sport:
                    line(m.red,[(.65,sill+.244),(.803,sill+.269),(.88,sill+.278)],.012,.022,sg)
                if self.sport or self.short:
                    for q in ([.384,.535] if self.sport else [.737]):
                        z=sill+.101
                        oval(self.trim,m.lining,sg*q,z,.061,.053,.025,20)
                        oval(self.trim,m.chrome,sg*q,z,.062,.054,.03,20,.007)
                        oval(self.trim,m.darkalloy,sg*q,z,.053,.045,.029,20,.0035)
                elif not self.van:
                    exhaust=[(.538,sill+.085,sill+.104),(.595,sill+.047,sill+.132),
                             (.776,sill+.046,sill+.134),(.828,sill+.061,sill+.111)]
                    band(m.chrome,exhaust,.022,sg)
                    band(m.lining,inset(exhaust,.01),.028,sg)
            if not self.van:
                band(m.black,mirror([(0,sill-.004,sill+.109),(.343,sill-.004,sill+.151),
                   (.549,sill-.003,sill+.203),(.732,sill+.01,sill+.19),(.878,sill+.051,sill+.155),
                   (.919,sill+.077,sill+.089)]),.012)
                if self.sport:
                    for q in (-.299,-.167,0,.167,.299):
                        line(m.darkalloy,[(q,sill+.003),(q,sill+.114)],.024,.018)
                if self.suv:
                    symline(m.chrome,[(0,sill+.053),(.422,sill+.056),(.55,sill+.115),(.833,sill+.114)],.021,.019)
            else:
                symline(m.black,[(0,.351),(.453,.356),(.821,.366)],.011,.015)

    def build(self):
        self.shell(); self.greenhouse()
        self.fascia(True);self.fascia(False)
        # Door trim and rocker strips must not cross a wheel aperture on either side.
        for x,y,z in self.body.verts+self.trim.verts:
            if abs(x)>self.track:
                assert (abs(y)-self.s.B/2)**2+(z-self.s.R)**2 >= self.s.R**2,(self.s.name,x,y,z)
        for obj,name in [(self.body,'BodyShell'),(self.trim,'BodyTrim'),(self.windows,'Glass_Windows'),
                         (self.cabin,'Interior'),(self.head,'Light_Headlight'),(self.tail,'Light_Taillight'),
                         (self.stop,'Light_Brake'),(self.turn[1],'Light_Blinker_L'),(self.turn[-1],'Light_Blinker_R')]:
            obj.make(name,self.root)
        for sg,side in ((1,'L'),(-1,'R')):
            wh=wheel_mesh(self.s,self.m,sg)
            for j,axle in enumerate(('F','R')):
                pos=(sg*self.track,(-1 if not j else 1)*self.s.B/2,self.s.R)
                name='Wheel_'+axle+side
                if not j:front=wh.make(name,self.root,pos)
                else:
                    wheel=bpy.data.objects.new(name,front.data)
                    bpy.context.scene.collection.objects.link(wheel)
                    wheel.parent=self.root; wheel.location=pos
                self.trim_caliper(sg,pos,name)
        return self.root
    def trim_caliper(self,sg,pos,name):
        # Fixed behind the spokes. Only wheel nodes revolve.
        c=Mesh()
        c.blob((pos[0]+sg*self.s.tire*.32,pos[1]+self.s.R*.418,pos[2]+.015),
               (.025,.044,.088),self.m.caliper,8,4)
        c.make('Caliper_'+name[-2:],self.root)

def path_for(spec):
    return MODELS/('traffic_'+spec.name+'.glb')
def bake_car(spec):
    fresh()
    Car(spec).build()
    for o in bpy.data.objects:
        if o.type=='MESH':
            print(' part',o.name,sum(len(f.vertices)-2 for f in o.data.polygons),'triangles')
    export(path_for(spec),spec.H,spec=spec)

def pose_car(spec,location,yaw,rear):
    path=path_for(spec)
    validate(path,spec.H,spec=spec)
    root=load(path)
    root.location=location
    root.rotation_mode='XYZ'
    root.rotation_euler=(0,0,radians(yaw))
    bpy.context.view_layer.update()
    # Check the imported lamp positions against the camera side of the stage (-Y).
    def centre(prefix):
        lamp=next(o for o in root.children if o.name.split('.')[0]==prefix)
        return lamp.matrix_world @ (sum(map(V,lamp.bound_box),V())/8)
    axis=(centre('Light_Headlight')-centre('Light_Taillight')).normalized()
    assert .45<abs(axis.x)<.8 and axis.y*(1 if rear else -1)>.62,(spec.name,axis)

def showroom(view):
    fresh()
    scene,cam=stage()
    scene.view_settings.exposure=-.48
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value=.33
    if view=='detail':
        scene.render.resolution_x=1600
        scene.render.resolution_y=760
        pose_car(FLEET[3],(-2.22,-.34,0),39,False)
        pose_car(FLEET[1],(2.22,.34,0),217,True)
        look(cam,(0,-12,3.43),(0,0,.79),ortho=9.25)
        light('Bank left',(-4,-4,6),(0,0,.64),1170,5.5,3.2,(1,.91,.80))
        light('Ceiling',(2,2,6.5),(0,0,.5),1250,7,.76,(.84,.94,1))
        light('Edge',(4.5,3.2,4.3),(1,0,1.),1270,3.6,1.,(.79,.91,1))
        light('Fill',(4,-5,3.9),(-.2,0,.55),495,4,2.5,(.92,.96,1))
        name='traffic_detail'
    else:
        rear=view=='rear'
        scene.render.resolution_x=2400
        scene.render.resolution_y=680
        step=4.72
        for i,idx in enumerate([4,1,0,3,2]):
            pose_car(FLEET[idx],((i-2)*step,0,0),144 if rear else 36,rear)
        look(cam,(0,-23.5,6.71),(0,0,.814),ortho=24.0)
        light('Main softbox',(-5,-6,8),(0,0,.4),3030,13,2.25,(1,.935,.84))
        light('Sky strip',(4,1,7),(2,0,0),2110,12,1,(.83,.92,1))
        light('Rear strip',(0,4,4.6),(0,0,.8),2760,16,1.45,(.78,.88,1))
        light('Front fill',(8,-5,4),(3,0,.71),850,5,2.4,(1,.95,.91))
        name='traffic_lineup_'+view+'34'
    light('Flank strip',(-10,-1,3.25),(0,0,.72),830,7,.62,(.87,.94,1))
    render(scene,name)

if __name__=='__main__':
    for spec in FLEET:
        if not args-{'catalog'} or 'export' in args or spec.name in args:bake_car(spec)
    for view in ('front','rear','detail'):
        if not args-{'catalog'} or 'render' in args or view in args:showroom(view)
