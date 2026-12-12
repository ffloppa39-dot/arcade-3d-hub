"""KAIKO-9 • 11 km crewed science vehicle, in metres.

Blender 4.5 LTS, no external files or add-ons required beyond bundled glTF/Draco.
Blender -b --factory-startup -t 6 --python-exit-code 1 -P blender/build_submersible.py
Options after -- : --glb-only, --no-export, --draft, --views front34 rear34 ...
The lofts and animation origins below use (+port,+up,+bow) throughout. Only
the mesh writer and the studio convert those points to Blender's Z-up basis.
"""
import argparse
import fcntl
import json
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Vector
import numpy as np
from math import sin, cos, pi, tau, sqrt, radians

DIR = Path(__file__).resolve().parent
RENDERS = DIR / 'renders'
OUT = DIR.parent / 'public' / 'assets' / 'models' / 'kaiko9_sub.glb'
LOCK = DIR / '.render.lock'
VIEWS = ('front34', 'rear34', 'profile', 'closeup', 'cockpit')
CLI = argparse.ArgumentParser()
CLI.add_argument('--glb-only', action='store_true')
CLI.add_argument('--no-export', action='store_true')
CLI.add_argument('--draft', action='store_true')
CLI.add_argument('--views', nargs='+', choices=VIEWS, default=list(VIEWS))
args = CLI.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.render.threads_mode = 'FIXED'
scene.render.threads = 6
scene.render.use_file_extension = True
scene.render.use_persistent_data = False
scene.render.use_overwrite = True
scene.render.use_placeholder = False
X, Y, Z = (Vector(e) for e in ((1,0,0), (0,1,0), (0,0,1)))
O = Vector((0, 0, 0))
EYE = Vector((0, .265, .405))
PITCH = -9.0
FOV_Y = 74.0
SPHERE = Vector((0, .105, 1.025))
RADIUS = .938
def B(p):
    return Vector((p[0], -p[2], p[1]))

def lin(rgb):
    if not isinstance(rgb, str):
        return tuple(rgb)
    rgb = rgb.lstrip('#')
    return tuple(((v+.055)/1.055)**2.4 if v>.04045 else v/12.92
                 for v in (int(rgb[i:i+2],16)/255 for i in range(0,6,2)))

def nrm(v):
    return Vector(v).normalized()

def basis(axis, ref=None):
    w = nrm(axis)
    if ref is None:
        ref = X if abs(w.x) < .94 else Y
    u = (ref - ref.dot(w)*w).normalized()
    return u, w.cross(u), w

def radial(a, u=X, v=Y):
    return cos(a)*u+sin(a)*v

def seq(a,b,n):
    return [a+(b-a)*k/n for k in range(n+1)]

def soft_path(p, passes=1):
    q = list(map(Vector,p))
    for _ in range(passes):
        q = [q[0]]+[a.lerp(b,f) for a,b in zip(q,q[1:]) for f in (.23,.77)]+[q[-1]]
    return q

MATS = {}
def material(tag,name,albedo,metal=.0,rough=.4,coat=0,light=0,alpha=1,sided=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not sided
    m.diffuse_color = (*lin(albedo),alpha)
    bs = m.node_tree.nodes.get('Principled BSDF')
    for key,val in [('Base Color',m.diffuse_color),('Metallic',metal),('Roughness',rough),
                    ('Coat Weight',coat),('Coat Roughness',.18),('Alpha',alpha)]:
        bs.inputs[key].default_value = val
    if light:
        bs.inputs['Emission Color'].default_value = (*lin(albedo),1)
        bs.inputs['Emission Strength'].default_value = light
    if alpha < 1:
        m.surface_render_method = 'BLENDED'
    MATS[tag] = m
    return m

material('paint','Mat_HullPaint','FFB111',.205,.319,.28)
material('frame','Mat_TitaniumFrame','475668',.79,.313)
material('ti','Mat_Ti6Al4V','94A7B5',.82,.268)
material('polish','Mat_PolishedInconel','C7D3DC',.94,.176)
material('coal','Mat_CeramicGraphite','222D38',.43,.303,.19)
material('black','Mat_Nitrile','101820',.06,.50)
material('strap','Mat_Webbing','344051',.12,.58)
material('seat','Mat_PilotGel','566877',.15,.62)
material('ivory','Mat_ArcticWhite','E6ECEC',.30,.28,.27)
material('gold','Mat_NiAlBronze','D99B4C',.81,.245)
material('orange','Mat_RescueOrange','FF5B13',.28,.304,.23)
material('red','Mat_EmergencyRed','C22216',.20,.28,.28)
material('glass','Mat_AcrylicDome','88CEEC',.24,.084,.85,alpha=.176)
material('flood','Mat_Floodlight_Emissive','D9F8FF',.1,.17,.32,light=11.0)
material('port','Mat_NavPort_Emissive','FF1B0C',.08,.18,.35,light=5.0)
material('stbd','Mat_NavStbd_Emissive','10FFA0',.08,.18,.35,light=4.6)
material('strobe','Mat_Strobe_Emissive','FF7804',.23,.21,.35,light=5.0)
material('cyan','Mat_PhosphorCyan','4DE9FF',.21,.23,.15,light=2.35)
material('amber','Mat_PhosphorAmber','FF951D',.12,.26,.18,light=2.10)
material('ice','Mat_PanelWhite','C4E6F9',.18,.33,light=.72)
material('seal','Mat_AcrylicEdge','284B62',.4,.14,.77)
material('wire','Mat_SignalLoom','206982',.33,.40)


# Share one PBR draw per mechanical subassembly. Hardware alloys keep their
# own exact base colour, roughness and metalness in a swatch atlas. Paint,
# frame, transparent surfaces and all dynamically lit parts stay addressable.
FINISH = ('frame','ti','polish','coal','black','strap','seat','ivory','gold',
          'orange','red','seal','wire')
SWATCH = {key:((j+.5)/16,.5) for j,key in enumerate(FINISH)}

def hardware_atlas():
    def srgb(x): return 12.92*x if x<=.0031308 else 1.055*x**(1/2.4)-.055
    base=np.ones((8,128,4),dtype=np.float32)
    rm=base.copy()
    for j,key in enumerate(FINISH):
        bs=MATS[key].node_tree.nodes.get('Principled BSDF')
        base[:,8*j:8*(j+1),:3]=[srgb(x) for x in bs.inputs['Base Color'].default_value[:3]]
        rm[:,8*j:8*(j+1),1]=bs.inputs['Roughness'].default_value
        rm[:,8*j:8*(j+1),2]=bs.inputs['Metallic'].default_value
    m=material('hardware','Mat_EngineeringFinishes','FFFFFF',1,1,.075)
    graph=m.node_tree
    bs=graph.nodes.get('Principled BSDF')
    for array,name,cspace in ((base,'K9_finishes','sRGB'),(rm,'K9_surface','Non-Color')):
        img=bpy.data.images.new(name+'.png',width=128,height=8,alpha=False,float_buffer=False)
        img.colorspace_settings.name=cspace
        img.file_format='PNG'
        img.pixels.foreach_set(array.ravel())
        img.update()
        img.pack()
        tex=graph.nodes.new('ShaderNodeTexImage')
        tex.image=img
        tex.interpolation='Closest'
        if cspace=='sRGB':
            graph.links.new(tex.outputs['Color'],bs.inputs['Base Color'])
        else:
            split=graph.nodes.new('ShaderNodeSeparateColor')
            graph.links.new(tex.outputs['Color'],split.inputs['Color'])
            graph.links.new(split.outputs['Green'],bs.inputs['Roughness'])
            graph.links.new(split.outputs['Blue'],bs.inputs['Metallic'])

hardware_atlas()

# Compact procedural mesh writer. Each moving assembly is ONE mesh with an
# unrotated pivot. Shared circumferential vertices give continuous shading.
parts = {}
class Part:
    def __init__(self,name,pivot=O,parent='SubRoot'):
        self.name = name
        self.pivot = Vector(pivot)
        self.parent = parent
        self.p = []
        self.f = []
        self.m = []
        self.uv = {}
        self.obj = None
        parts[name] = self
    def vertex(self,p):
        self.p.append(Vector(p))
        return len(self.p)-1
    def face(self,ids,mat,rev=False,uv=None):
        ids = list(ids)
        if rev:
            ids.reverse()
            if uv is not None: uv = uv[::-1]
        if uv is not None:
            self.uv[len(self.f)] = uv
        self.f.append(ids)
        self.m.append(mat)
    def join(self,a,b,mat,rev=False,close=True):
        if len(a)==1 and len(b)==1: return
        n = max(len(a),len(b))
        for j in range(n-int(not close)):
            k = (j+1)%n
            if len(a)==1:
                self.face((a[0],b[k],b[j]),mat,rev)
            elif len(b)==1:
                self.face((a[j],a[k],b[0]),mat,rev)
            else:
                self.face((a[j],a[k],b[k],b[j]),mat,rev)
    def grid(self,rows,mat,rev=False,close=False,wrap=False,rect=None):
        rings = [[self.vertex(p) for p in row] for row in rows]
        if wrap: rings.append(rings[0])
        for k,(a,b) in enumerate(zip(rings,rings[1:])):
            m = mat[k] if isinstance(mat,(tuple,list)) else mat
            if rect is None:
                self.join(a,b,m,rev,close)
            else:
                u0,v0,u1,v1 = rect
                for j in range(len(a)-1):
                    us = [(u1-u0)*i/(len(a)-1)+u0 for i in (j,j+1)]
                    vs = [(v1-v0)*i/(len(rings)-1)+v0 for i in (k,k+1)]
                    self.face((a[j],a[j+1],b[j+1],b[j]),m,rev,
                              [(us[0],vs[0]),(us[1],vs[0]),(us[1],vs[1]),(us[0],vs[1])])
        return rings
    def lathe(self,p,axis,profile,mat,n=16,rev=False,arc=None,ref=None,loop=False):
        u,v,w = basis(axis,ref)
        p = Vector(p)
        start,end = (0,tau) if arc is None else arc
        d = [radial(a,u,v) for a in seq(start,end,n)[:n+(arc is not None)]]
        rows = [[p+z*w+r*e for e in d] if r>1e-7 else [p+z*w] for z,r in profile]
        return self.grid(rows,mat,rev,arc is None,loop)
    def pipe(self,points,r,mat,n=7,passes=0,caps=False):
        points = soft_path(points,passes)
        radii = r if isinstance(r,(tuple,list)) else [r]*len(points)
        u = None
        rows = []
        for i,(p,rad) in enumerate(zip(points,radii)):
            w = (points[min(i+1,len(points)-1)]-points[max(i-1,0)]).normalized()
            if u is not None and abs(u.dot(w))>.99: u=None
            u,v,w = basis(w,u)
            rows.append([p+rad*radial(t*tau/n,u,v) for t in range(n)])
        if mat=='braid':
            start=len(self.f)
            rings=self.grid(rows,'decals',close=True)
            lengths=np.cumsum([0]+[(b-a).length for a,b in zip(points,points[1:])])
            u0,v0,u1,v1=TILES['braid']
            for i in range(len(rows)-1):
                lo,hi=[u0+(u1-u0)*v/lengths[-1] for v in lengths[i:i+2]]
                for j in range(n):
                    a,b=[v0+(v1-v0)*k/n for k in (j,j+1)]
                    self.uv[start+i*n+j]=[(lo,a),(lo,b),(hi,b),(hi,a)]
        else:
            rings = self.grid(rows,mat,close=True)
        if caps:
            self.face(rings[0],mat,True)
            self.face(rings[-1],mat)
    def spindle(self,a,b,r,mat,n=10,lip=.12,caps=False):
        a,b = Vector(a),Vector(b)
        L = (b-a).length
        h = min(lip*r,L*.23)
        profile = [(0,r-h),(h,r),(L-h,r),(L,r-h)] if lip else [(0,r),(L,r)]
        rings=self.lathe(a,b-a,profile,mat,n)
        if caps:
            self.face(rings[0],mat,True)
            self.face(rings[-1],mat)
    def bolt(self,p,axis,r=.018,mat='ti',n=6):
        rings=self.lathe(p,axis,[(0,r),(.37*r,.90*r)],mat,n)
        self.face(rings[-1],mat)
    def orb(self,p,r,mat,n=14,k=7,axis=Z):
        if isinstance(r,(int,float)): r=(r,r,r)
        a,b,c = r
        u,v,w=basis(axis)
        p = Vector(p)
        rows = [[p+w*(sin(t)*c)+a*cos(t)*u*cos(i*tau/n)+b*cos(t)*v*sin(i*tau/n)
                 for i in range(n)] for t in seq(-pi/2,pi/2,k)[1:-1]]
        self.grid([[p-c*w]]+rows+[[p+c*w]],mat,close=True)
    def panel(self,p,u,v,width,height,corner,profile,mat,res=3,cap=True,back=False):
        # Rounded, shouldered extrusions in any panel plane. (depth, inset).
        p,u,v=Vector(p),nrm(u),nrm(v)
        w = u.cross(v).normalized()
        rows = []
        for h,d in profile:
            row = []
            for i,(sx,sy) in enumerate(((1,1),(-1,1),(-1,-1),(1,-1))):
                q=p+h*w+(width*.5-corner)*sx*u+(height*.5-corner)*sy*v
                for a in seq(i*pi/2,(i+1)*pi/2,res):
                    row.append(q+max(.0001,corner-d)*radial(a,u,v))
            rows.append(row)
        rings = self.grid(rows,mat,close=True)
        if cap: self.face(rings[-1],mat[-1] if isinstance(mat,list) else mat)
        if back: self.face(rings[0],mat[0] if isinstance(mat,list) else mat,True)
        return rings
    def label(self,p,u,v,w,h,tile,mat='decals'):
        a,b = nrm(u)*w*.5, nrm(v)*h*.5
        p=Vector(p)
        self.grid([[p-a-b,p+a-b],[p-a+b,p+a+b]],mat,rect=TILES[tile])
    def bake(self):
        if self.f:
            me = bpy.data.meshes.new(self.name+' surface')
            me.from_pydata([B(v-self.pivot) for v in self.p],[],self.f)
            use_palette=self.name!='HullFrame' and not self.name.startswith('Studio ')
            faces=self.m.copy()
            if use_palette:
                for j,tag in enumerate(self.m):
                    if tag in SWATCH:
                        faces[j]='hardware'
                        self.uv[j]=[SWATCH[tag]]*len(self.f[j])
            slots = {name:i for i,name in enumerate(dict.fromkeys(faces))}
            for name in slots: me.materials.append(MATS[name])
            me.polygons.foreach_set('material_index',np.array([slots[m] for m in faces],dtype=np.int32))
            me.polygons.foreach_set('use_smooth',np.ones(len(self.f),dtype=np.bool_))
            if self.uv:
                uv = me.uv_layers.new(name='Instruments')
                uvdata = np.zeros((len(me.loops),2),dtype=np.float32)
                for f,coords in self.uv.items():
                    i = me.polygons[f].loop_start
                    uvdata[i:i+len(coords)] = coords
                uv.data.foreach_set('uv',uvdata.ravel())
            me.update()
            me.set_sharp_from_angle(angle=radians(49))
        else: me=None
        obj = bpy.data.objects.new(self.name,me)
        if not me: obj.empty_display_size=.075
        scene.collection.objects.link(obj)
        self.obj = obj
        parent = parts.get(self.parent)
        obj.parent = parent.obj if parent else None
        obj.location = B(self.pivot-(parent.pivot if parent else O))
        return obj

root=Part('SubRoot',parent=None)
shell=Part('HullShell')
frame=Part('HullFrame')
armor=Part('PressureVessel')
trim=Part('ServiceFittings')
glass=Part('AcrylicDome',SPHERE)
cockpit=Part('CockpitInterior',SPHERE)
flood=Part('Light_FloodMain',(0,1.083,1.235))
port=Part('Light_NavPort',(1.18,.476,.545))
stbd=Part('Light_NavStbd',(-1.18,.476,.545))
strobe=Part('Light_Strobe',(0,1.242,-.635))
Part('Light_ScanBeam',(0,-.2,2.55))
Part('CockpitEye',EYE,parent='CockpitInterior')


# Original single-line instrument alphabet. Coordinates span four by six
# divisions. Supersampled vector plots are baked directly to packed PNGs.
GLYPH = {
 'A':'060210304246 0343','B':'0006404152 0006304021324303 033343453606',
 'C':'4110100105163645','D':'000630 003041453606','E':'40000646 0333',
 'F':'400006 0333','G':'41101001051636454323','H':'0006 4046 0343',
 'I':'0040 2026 0646','J':'004045361605','K':'0006 4004 1346',
 'L':'000646','M':'0600234046','N':'06004640','O':'103041453616050110',
 'P':'06003041423303','Q':'103041453616050110 2446','R':'06003041423303 2346',
 'S':'411010010213334445361605','T':'0040 2026','U':'000516364540',
 'V':'0003264340','W':'0006234640','X':'0046 4006','Y':'002340 2326',
 'Z':'00400646','0':'103041453616050110 0541','1':'112026 0646',
 '2':'0110304142030646','3':'0030414233233344453606',
 '4':'3036 304000 30040444','5':'4000033344453606','6':'4030100105163645443303',
 '7':'004016','8':'103041423313020110 1304051636454433',
 '9':'03334341301001020343453606','.':'2526',',':'2517','-':'0343',
 '/':'4006',':':'2122 2425','+':'2125 0343','%':'0001111000 4006 3545463635',
 '>':'004306','<':'400346','[':'30000636',']':'10404616','=':'0242 0444',
 '_':'0646','|':'2026','(':'30111536',')':'10313516','!':'2024 2626',
 '#':'1016 3036 0242 0444','^':'022042','*':'0242 0044 4004'
}
GLYPH.update(B='06003041423303 3344453606',C='4130100105163645',
             D='06003041453606',G='41301001051636454323',
             S='413010010213334445361605', **{'2':'0110304142060646','4':'3036 30040444',
             '9':'03334241301001021343453606'})
TILES = {}
def rgba(c):
    if isinstance(c,str):
        return tuple(int(c[i:i+2],16) for i in (0,2,4))+(255,)
    return tuple(c) if len(c)==4 else tuple(c)+(255,)

class Atlas:
    def __init__(self,w,h,bg):
        self.w=w
        self.h=h
        self.a=np.zeros((h,w,4),dtype=np.uint8)
        self.a[:]=rgba(bg)
    def put(self,name,x,y,c):
        data = c.a.reshape(c.h,2,c.w,2,4).mean(axis=(1,3)).astype(np.uint8)
        self.a[y:y+c.h,x:x+c.w]=data
        TILES[name]=((x+.5)/self.w,1-(y+c.h-.5)/self.h,
                     (x+c.w-.5)/self.w,1-(y+.5)/self.h)
    def pack(self,name):
        img=bpy.data.images.new(name+'.png',width=self.w,height=self.h,
                                alpha=True,float_buffer=False)
        img.colorspace_settings.name='sRGB'
        img.alpha_mode='STRAIGHT'
        img.file_format='PNG'
        img.pixels.foreach_set((self.a[::-1].astype(np.float32)/255).ravel())
        img.update()
        img.pack()
        return img

class Plot:
    def __init__(self,w,h,color):
        self.w=w
        self.h=h
        self.a=np.empty((h*2,w*2,4),dtype=np.uint8)
        self.a[:]=rgba(color)
    def rect(self,x,y,w,h,c):
        self.a[max(0,round(2*y)):max(0,round(2*(y+h))),
               max(0,round(2*x)):max(0,round(2*(x+w)))]=rgba(c)
    def line(self,x,y,x2,y2,c,t=2):
        r=t/2
        x0=max(0,int((min(x,x2)-r)*2))
        x1=min(self.w*2,math.ceil((max(x,x2)+r)*2))
        y0=max(0,int((min(y,y2)-r)*2))
        y1=min(self.h*2,math.ceil((max(y,y2)+r)*2))
        if x0>=x1 or y0>=y1: return
        yy,xx=np.ogrid[y0:y1,x0:x1]
        dx,dy=x2-x,y2-y
        a,b=xx*.5+.25-x,yy*.5+.25-y
        u=np.clip((a*dx+b*dy)/max(1e-8,dx*dx+dy*dy),0,1)
        ix=(a-u*dx)**2+(b-u*dy)**2<=r*r
        self.a[y0:y1,x0:x1][ix]=rgba(c)
    def poly(self,points,c,t=2,closed=False):
        pts=list(points)
        if closed: pts.append(pts[0])
        for a,b in zip(pts,pts[1:]): self.line(*a,*b,c,t)
    def arc(self,x,y,r,c,t=2,a0=0,a1=tau):
        self.poly([(x+r*cos(a),y+r*sin(a)) for a in seq(a0,a1,max(10,int((a1-a0)*sqrt(r)*1.5)))],c,t)
    def text(self,x,y,s,h,c,t=None,space=.975,slant=0,stretch=1.0,align=0):
        if t is None: t=h*.118
        h-=t
        k=h/6
        x=x+t/2-(max(0,len(s)-1)*space*h*stretch+4*k*stretch)*align
        y+=t/2
        for ch in s:
            for path in GLYPH.get(ch,'').split():
                self.poly([(x+(int(a)*stretch+(6-int(b))*slant)*k,y+int(b)*k)
                          for a,b in zip(path[::2],path[1::2])],c,t)
            x+=h*space*stretch
    def fill(self,vertices,color):
        # Even/odd scanline fill for cut vinyl. Twice-resolution raster.
        vertices=np.array(vertices)*2
        col=rgba(color)
        for i in range(max(0,int(vertices[:,1].min())),min(self.h*2,int(vertices[:,1].max()+1))):
            y=i+.5
            xs=[]
            for p,q in zip(vertices,np.roll(vertices,-1,axis=0)):
                if (p[1]<=y<q[1]) or (q[1]<=y<p[1]):
                    xs.append(p[0]+(y-p[1])*(q[0]-p[0])/(q[1]-p[1]))
            xs.sort()
            for a,b in zip(xs[::2],xs[1::2]):
                self.a[i,max(0,round(a)):min(self.w*2,round(b))]=col
    def insignia(self,color):
        # Cut-out heavy grotesk. The O and 9 retain stencil bridges.
        k=[(0,0),(33,0),(33,57),(48,57),(105,0),(150,0),(77,70),
           (152,144),(106,144),(47,87),(33,87),(33,144),(0,144)]
        a=[(0,144),(49,0),(107,0),(158,144),(121,144),(111,112),(47,112),(36,144)]
        i=[(0,0),(39,0),(39,144),(0,144)]
        o=[(24,0),(126,0),(150,24),(150,120),(126,144),(24,144),(0,120),(0,24)]
        dash=[(0,60),(95,60),(95,89),(0,89)]
        nine=[(24,0),(126,0),(150,24),(150,119),(125,144),(9,144),(9,115),
              (108,115),(116,107),(116,89),(21,89),(0,68),(0,22)]
        for j,(x,shape) in enumerate(zip((10,195,387,462,648,839,975),(k,a,i,k,o,dash,nine))):
            def draw(poly,col):
                self.fill([(x+t+(144-y)*.111,15+y) for t,y in poly],col)
            draw(shape,color)
            clear=(0,0,0,0)
            if j==1: draw([(55,85),(73,28),(84,28),(102,85)],clear)
            if j==4:
                draw([(34,38),(42,29),(108,29),(116,38),(116,106),(108,115),(42,115),(34,106)],clear)
                draw([(71,-2),(78,-2),(78,146),(71,146)],clear)
            if j==6:
                draw([(34,37),(42,28),(108,28),(116,37),(116,62),(42,62),(34,54)],clear)
                draw([(71,-2),(78,-2),(78,94),(71,94)],clear)
    def raster(self):
        self.a[::6,:,:3]=(self.a[::6,:,:3].astype(np.uint16)*91//100).astype(np.uint8)

def atlas_mat(tag,name,image,sticker=False):
    m=material(tag,name,'FFFFFF' if sticker else '050B11',.18 if sticker else .06,.41 if sticker else .45,.045 if sticker else .0)
    graph=m.node_tree
    bs=graph.nodes.get('Principled BSDF')
    tex=graph.nodes.new('ShaderNodeTexImage')
    tex.image=image
    tex.interpolation='Linear'
    if sticker:
        m.surface_render_method='DITHERED'
        graph.links.new(tex.outputs['Color'],bs.inputs['Base Color'])
        graph.links.new(tex.outputs['Alpha'],bs.inputs['Alpha'])
    else:
        bs.inputs['Specular IOR Level'].default_value=.048
        graph.links.new(tex.outputs['Color'],bs.inputs['Emission Color'])
        bs.inputs['Emission Strength'].default_value=2.0
    return m

def build_graphics():
    black=(0,0,0,0)
    ink='16222D'
    clf='EAF4F7'
    a=Atlas(1536,920,black)
    for i,c in enumerate((ink,clf)):
        q=Plot(1160,174,black)
        q.insignia(c)
        a.put(('logo','logoW')[i],4,4+181*i,q)
        q=Plot(644,108,black)
        q.text(6,9,'11000M',84,c,13,space=1.09,slant=.108,stretch=1.22)
        a.put(('depth','depthW')[i],4,375+i*122,q)
        q=Plot(292,152,black)
        # Bathymetry roundel. Three contours and a drop-line.
        q.arc(75,76,63,c,8)
        for k in range(3):
            q.poly([(35+k*5,52+k*17),(75,74+k*15),(115-k*5,52+k*17)],c,7)
        q.line(75,29,75,51,c,8)
        q.text(158,35,'09',73,c,12,space=1.18,slant=.12)
        a.put(('mission','missionW')[i],1190,6+i*174,q)
    q=Plot(666,68,black)
    q.text(5,8,'HADAL RESEARCH',48,ink,7,space=1.07,stretch=1.05)
    a.put('agency',662,368,q)
    q=Plot(492,72,black)
    q.text(6,7,'NO STEP',50,clf,7,space=1.35)
    a.put('step',662,448,q)
    q=Plot(804,94,black)
    q.text(4,5,'DIVE  /  TRIM  /  O2',32,clf,4.4,space=1.16)
    for k in range(32):
        q.rect(7+24*k,54,9,30 if k%4==0 else 12,clf if k<28 else 'FF660E')
    a.put('rules',662,650,q)
    q=Plot(282,142,black)
    q.poly([(9,126),(79,12),(149,126)],'FFB40B',12,True)
    q.text(55,48,'!',53,'FFB40B',10)
    for i in range(4): q.rect(169,32+25*i,99 if i%2 else 76,8,clf)
    a.put('warning',1220,446,q)
    for j,key in enumerate(('FL','FR','RL','RR')):
        q=Plot(276,126,black)
        q.text(21,12,key,100,ink,19,space=1.20,stretch=1.38,slant=.1)
        a.put('code'+key,32+372*j,779,q)
    # Moulded high-pressure loom weave. Two directions, under/over shading
    # and highlighted round fibres. Longitudinal UV runs left to right.
    q=Plot(640,104,'151C24')
    yy,xx=np.mgrid[0:208,0:1280]
    y,x=yy/208,xx/1280
    a1=x*42+y*7
    a2=x*42-y*7
    top=(np.floor(a1)+np.floor(a2)).astype(int)%2
    phase=np.where(top>0,a1%1,a2%1)
    middle=np.sin(phase*pi)**.46
    satin=(.51+.49*np.cos(phase*8*pi))*(.73+.27*np.sin(x*1000))
    sheen=middle*(.57+.37*(top>0))*(.48+.52*satin)
    for j,base in enumerate((61,79,89)):
        q.a[:,:,j]=np.uint8(9+sheen*base)
    a.put('braid',4,651,q)
    atlas_mat('decals','Mat_TransferStencils',a.pack('K9_enamel'),True)

    dark='03131D'
    cyan='52E7FC'
    sea='2C9BB0'
    dim='125064'
    amber='FFA732'
    low='82481B'
    white='CDF9FC'
    orange='FF6936'
    a=Atlas(2048,768,'010509')
    q=Plot(756,468,dark)
    # Sonar PPI. Range bins, seafloor returns, sweep sector, instrument header.
    xx,yy=366,246
    ys,xs=np.ogrid[:q.h*2,:q.w*2]
    dx,dy=(xs*.5-xx),(ys*.5-yy)
    dist=np.hypot(dx,dy)
    angle=np.mod((np.arctan2(dy,dx)+.90),tau)
    glow=np.where(dist<187,np.exp(-angle*2.45)*(.30+.64*dist/187),0)
    for i,v in enumerate((20,150,170)):
        q.a[:,:,i]+=np.uint8(glow*v)
    for r in (40,80,120,160,186,193): q.arc(xx,yy,r,dim if r<184 else sea,1.8 if r<184 else 2.4)
    for i in range(60):
        a0=i*tau/60
        def polar(r):
            return (xx+r*cos(a0),yy+r*sin(a0))
        q.line(*polar(186),*polar(173 if i%5==0 else 181),cyan if i%5==0 else sea,2.6)
        if i%5==0: q.line(*polar(6),*polar(168),dim,1.5)
    for u in range(4):
        q.poly([(xx+(r+u*5)*cos(k),yy+(r+u*5)*sin(k))
                for k in seq(.45,3.8,88)
                for r in [114+11*cos(k*7)+13*cos(k*4)+7*sin(k*19+u*.32)]],(12,92+u*22,105+u*19),2)
    q.line(xx,yy,xx+186*cos(-.9),yy+186*sin(-.9),white,3)
    q.poly([(xx-9,yy+8),(xx,yy-12),(xx+9,yy+8),(xx,yy+4)],cyan,3,True)
    for x,y in ((278,144),(413,159),(436,254),(356,308),(493,192)):
        q.arc(x,y,4,amber,5)
        q.arc(x,y,12,amber,1.5)
    q.rect(0,0,756,39,dim)
    q.text(19,9,'01 / ACTIVE SONAR',22,white,3)
    q.text(733,10,'240 M',20,cyan,3,align=1)
    for i,s in enumerate(('090','060','030','000','330','300')):
        q.text(12,69+i*61,s,17,sea if i!=3 else white,2.6)
        q.rect(16,98+i*61,70,2,dim)
    for i,(s,v) in enumerate([('FREQ','24 KHZ'),('GAIN','82 %'),('RANGE','240 M'),('ECHO','+09')]):
        q.text(596,74+89*i,s,16,sea,2.5)
        q.text(596,103+89*i,v,22,cyan if i!=3 else amber,3.1)
    q.text(18,432,'TX',18,cyan)
    for i in range(12): q.rect(69+i*8,432,5,17,cyan if i<8 else dim)
    q.text(728,429,'PPI / LIVE',16,white,2.2,align=1)
    q.raster()
    a.put('sonar',5,4,q)
    q=Plot(596,468,'180E06')
    q.rect(0,0,596,41,'663812')
    q.text(17,9,'02 / BATHYMETRY',23,'FFE1A6',3.2)
    q.text(573,10,'SYS',20,amber,3,align=1)
    q.text(24,65,'DEPTH',22,amber,3.3)
    q.text(23,102,'2150',104,'FFB347',14,space=1.08,stretch=1.13)
    q.text(485,172,'M',31,amber,4)
    for i in range(44):
        q.rect(25+i*12.5,219,4,24 if i%5==0 else 12,amber if i<22 else low)
    q.text(24,255,'PRESSURE',20,amber,3)
    q.text(24,293,'021.7',56,'FFCF8C',8,space=1.07)
    q.text(309,319,'MPA',24,amber,3)
    q.line(24,369,569,369,low,2)
    q.text(23,391,'T  +03.1 C',23,amber,3.1)
    q.text(565,391,'O2  21.0',23,cyan,3.1,align=1)
    q.rect(22,437,526,4,low)
    q.raster()
    a.put('depthLCD',775,4,q)
    q=Plot(624,468,dark)
    q.rect(0,0,q.w,41,dim)
    q.text(16,9,'03 / HULL STATUS',22,white,3.0)
    q.text(599,10,'OK',22,cyan,3.2,align=1)
    for i in range(13): q.rect(26+24*i,55,1.5,370,'0B3343')
    for i in range(16): q.rect(26,56+i*24,290,1.5,'0B3343')
    cx=169
    for side in (-1,1):
        def pairs(pts): return [(cx+x*side,y) for x,y in pts]
        q.poly(pairs([(0,71),(25,76),(54,106),(66,157),(66,261),(49,347),(23,393),(0,398)]),cyan,3)
        q.poly(pairs([(0,82),(27,91),(52,117),(62,156),(0,156)]),sea,2)
        for y in (154,292):
            q.poly(pairs([(69,y),(104,y-4),(116,y+7),(116,y+42),(105,y+53),(69,y+48)]),cyan,2.8,True)
            for k in range(3): q.poly(pairs([(72,y+12+10*k),(110,y+12+10*k)]),sea,2)
        q.poly(pairs([(53,335),(105,359),(110,376),(40,365)]),amber,3)
        q.poly(pairs([(38,176),(44,180),(44,304),(34,318),(17,318),(14,181)]),sea,3,True)
    q.arc(cx,141,41,sea,2)
    q.rect(166,68,5,337,dim)
    for i,(s,v) in enumerate((('INTEGRITY','100 %'),('BATTERY','98 %'),('BALLAST','TRIM'))):
        y=72+126*i
        q.text(349,y,s,19,sea,3)
        q.text(349,y+33,v,41,cyan if i<2 else amber,5.8)
        for k in range(17):
            q.rect(349+k*14,y+89,10,12,
                   (amber if 5<k<11 else low) if i==2 else cyan if k<17-i else dim)
    q.raster()
    a.put('hullLCD',1389,4,q)
    for i,(key,title,labels) in enumerate((
        ('left','PWR BUS  A',['INT','EXT','RES','PMP']),
        ('right','NAV / COM',['VHF','INS','LOG','DVL']),
        ('upper','LIFE SUPPORT',['AIR','O2','CO2','AUX']))):
        q=Plot(652,126,'051620')
        q.text(21,13,title,27,cyan if i!=2 else amber,3.5,space=1.18)
        q.line(20,56,631,56,dim,3)
        for k,s in enumerate(labels):
            q.rect(26+155*k,78,8,28,amber if k==2 else sea)
            q.text(50+155*k,80,s,23,white,3.2)
        a.put(key,10+i*676,487,q)
    q=Plot(1364,106,dark)
    for i in range(81):
        q.rect(28+16.3*i,6,3,37 if i%10==0 else 22 if i%5==0 else 12,cyan if i==40 else sea)
        if i%10==0: q.text(29+16.3*i,56,('%03d'%((i-40)%360)),24,white,3,align=.5)
    q.poly([(660,4),(680,26),(700,4)],amber,5)
    a.put('bearing',8,636,q)
    atlas_mat('lcd','Mat_AvionicsLCD',a.pack('K9_instruments'))

build_graphics()


# Syntactic-foam panels are independent shouldered patches over a continuous
# black pressure envelope. Half-breadths follow a cubic naval table of offsets.
SECTIONS = [
  # station, maximum beam/2, vertical radius, centre height
  (-2.515,.209,.218,.082),(-2.470,.314,.313,.061),(-2.295,.505,.488,.039),
  (-1.98,.694,.649,.061),(-1.58,.801,.768,.098),(-1.16,.872,.847,.137),
  (-.72,.926,.898,.166),(-.23,.971,.938,.181),(.18,.998,.969,.165),
  (.59,.997,.983,.133),(.87,.992,.977,.110),(1.055,.989,.974,.105)
]
def section(z):
    i=next((i for i in range(len(SECTIONS)-1) if SECTIONS[i+1][0]>=z),len(SECTIONS)-2)
    a,b=SECTIONS[i:i+2]
    l,r=SECTIONS[max(0,i-1)],SECTIONS[min(len(SECTIONS)-1,i+2)]
    dz=b[0]-a[0]
    t=(z-a[0])/dz
    return tuple((1-3*t*t+2*t**3)*a[j]+(3*t*t-2*t**3)*b[j]+dz*(
        (t-2*t*t+t**3)*(b[j]-l[j])/(b[0]-l[0])+
        (t**3-t*t)*(r[j]-a[j])/(r[0]-a[0])) for j in (1,2,3))

def skin(z,a,d=0):
    rx,ry,cy=section(z)
    c=cos(a)
    return Vector(((rx+d)*sin(a)*(1+.035*c),cy+(ry+d)*c,z))

def fairing_patch(part,side,z0,z1,a0,a1,n,m,mat,d=0,flange=False,tile=None):
    # a0, a1 may vary with station to draw swept, converging seams.
    def at(a,z): return a(z) if callable(a) else a
    rows=[]
    for z in seq(z0,z1,n):
        ang=seq(at(a0,z),at(a1,z),m)
        rows.append([skin(z,radians(a*side),d) for a in ang])
    if tile:
        rows=list(zip(*rows))[::-1]
        if side>0: rows=[row[::-1] for row in rows]
        part.grid(rows,mat,rect=TILES[tile])
    else:
        part.grid(rows,mat,rev=side>0)
    if flange:
        rim=rows[0][:-1]+[row[-1] for row in rows[:-1]]+rows[-1][:0:-1]+[row[0] for row in rows[:0:-1]]
        inset=[p+(Vector((0,section(p.z)[2],p.z))-p).normalized()*.023 for p in rim]
        part.grid([rim,inset],mat,rev=side<0,close=True)

def build_hull():
    # The upper saddle has crown panels, cheek fairings and a lower chine.
    zs=[-2.515,-2.49,-2.4,-2.295,-2.16,-1.98,-1.78,-1.58,-1.36,-1.16,-.88,-.52,-.21,.12,.48,.75,.93,1.05]
    armor.grid([[skin(z,i*tau/48,-.015) for i in range(48)] for z in zs],'coal',rev=True,close=True)
    for s in (-1,1):
        for za,zb,n in ((-2.474,-1.616,7),(-1.597,.415,10),(.433,1.021,4)):
            upper=lambda z: 14.3-3.8*z
            waist=lambda z: 72+4.7*z
            fairing_patch(shell,s,za,zb,upper,waist,n,9,'paint',.007,True)
            fairing_patch(shell,s,za,zb,lambda z:waist(z)+1.16,
                          lambda z:99.0+8.9*cos((z-.25)*1.42),n,5,'paint',-.001,True)
        # Chamfered insert around service channel.
        fairing_patch(armor,s,-2.334,.988,lambda z:105+7*cos((z-.2)*1.25),
                      lambda z:122+9*cos(z*1.16),16,4,'frame',-.003,True)
        fairing_patch(armor,s,-2.371,-1.818,24.8,56.7,6,6,'coal',.015,True)
        for j in range(6):
            z=-2.319+j*.084
            fairing_patch(trim,s,z,z+.033,27,54,1,4,'ti',.032)
        # Marker bands and markings follow the cheek's compound curvature.
        fairing_patch(trim,s,-1.536,-1.427,21.6,64,2,9,'ivory',.014)
        fairing_patch(trim,s,-1.401,-1.367,21.6,64,1,9,'coal',.015)
        fairing_patch(trim,s,-1.236,.291,38.4,54.9,12,4,'decals',.015,tile='logo')
        fairing_patch(trim,s,-1.155,-.148,56.5,61.8,10,2,'decals',.015,tile='agency')
        fairing_patch(trim,s,.476,.959,31,46,5,4,'decals',.016,tile='mission')
        fairing_patch(trim,s,-.995,-.207,74.1,83.4,8,3,'decals',.01,tile='depth')
        # Recessed service fasteners following the panel rake.
        for z in (-1.567,-.997,-.255,.375,.483,.958):
            for a in (17.7-3.8*z,68.7+4.6*z):
                point=skin(z,s*radians(a),.007)
                norm=(point-Vector((0,section(z)[2],z))).normalized()
                trim.bolt(point,norm,.015,'frame',6)
        for h in range(3):
            z=-1.43+.118*h
            fairing_patch(trim,s,z,z+.066,71,81,1,2,'coal',.013)
        # Low-profile lifting points and lock tabs on the treatment panels.
        pa=skin(-.71,s*radians(26),.007)
        pb=skin(-.224,s*radians(24),.007)
        n=nrm((s*.429,.895,-.115))
        trim.pipe([pa-.015*n,pa+.062*n,pa+.071*n+.057*Z,pb+.071*n-.06*Z,
                   pb+.059*n,pb-.015*n],.018,'frame',8,1)
        for q in (pa,pb):
            trim.lathe(q,n,[(-.011,.047),(.011,.043),(.019,.031),(.021,.017)],
                         ['coal','ti','frame'],10)
        for z in (-1.52,.362):
            a=s*radians(33 if z>0 else 42)
            e=skin(z,a,.009)
            n=nrm((sin(a),cos(a),-.13))
            trim.lathe(e,n,[(-.003,.041),(.004,.043),(.008,.032),(.009,.028),(.01,0)],
                       ['coal','ti','frame','coal'],10)
            trim.bolt(e+.009*n,n,.018,'ti')
        # Black diagonal stripe and short white datum, above the ballast tank.
        for n,mat in enumerate(('coal','ivory')):
            fairing_patch(trim,s,-1.278,-1.237,83+n*6,87+n*6,1,2,mat,.009)
        for za,zb in ((-1.14,-1.045),(-1.011,-.835),(-.796,-.43),(-.395,.074)):
            fairing_patch(trim,s,za,zb,89.8,91.4,3,1,'coal',.009)
        for j in range(7):
            z=-1.12+j*.173
            fairing_patch(trim,s,z,z+.015,92.7,96,1,1,'coal',.008)
        # Two high-visibility latches on the upper rear access cover.
        for z in (-2.169,-1.756):
            a=s*radians(16)
            e=skin(z,a,.011)
            n=nrm((sin(a),cos(a),-.37))
            trim.bolt(e,n,.027,'frame',8)
            trim.bolt(e+.01*n,n,.012,'orange')
        # Longitudinal bottom belly protection.
        fairing_patch(armor,s,-2.318,.914,134,171,14,4,'black',-.005,True)
    for za,zb,n in ((-2.478,-1.62,7),(-1.599,-.820,5),(-.806,.430,7),(.445,1.02,4)):
        fairing_patch(shell,1,za,zb,lambda z:-13.4+3.8*z,lambda z:13.4-3.8*z,n,7,'paint',.004,True)
    fairing_patch(armor,1,-1.593,-.835,-14,14,5,6,'frame',.018,True)
    for z in (-1.48,-1.37,-1.26,-1.15,-1.04,-.93):
        fairing_patch(trim,1,z,z+.032,-12,12,1,5,'black',.037)
    # Flush personnel hatch, six dog locks, release crank and rescue bale.
    p=Vector((0,1.105,-.081))
    armor.lathe(p,Y,[(-.098,.383),(.005,.371),(.026,.346),(.029,.308),
              (.019,.293),(.023,.272),(.049,.259),(.067,.197),(.076,0)],
              ['frame','ti','coal','black','black','ti','ivory','ivory'],36)
    for j in range(12):
        v=radial(j*tau/12,X,Z)
        trim.bolt(p+.327*v+.029*Y,Y,.017,'polish')
    for s in (-1,1):
        trim.pipe([p+.105*s*X+.063*Y-.075*Z,p+.105*s*X+.10*Y-.075*Z,
                   p+.105*s*X+.108*Y+.086*Z,p+.105*s*X+.059*Y+.086*Z],.013,'orange',7,1)
    trim.lathe(p,Y,[(.075,.068),(.096,.062),(.096,.036),(.105,.033),(.105,0)],['coal','ti','gold','black'],12)
    p=strobe.pivot
    armor.lathe(p,Y,[(-.204,.125),(-.083,.116),(-.049,.081),(-.03,.075),(-.025,.069)],
                ['frame','coal','ti','black'],16)
    strobe.lathe(p,Y,[(-.035,.063),(.015,.061),(.043,.047),(.052,.03),(.055,0)],'strobe',18)
    # Aft release plate and service hub at the end of the taper.
    p=Vector((0,.082,-2.49))
    armor.lathe(p,-Z,[(-.085,.29),(.008,.264),(.034,.239),(.036,.194),(.026,.184),
          (.038,.166),(.067,.144),(.074,.09),(.068,0)],['frame','ti','frame','black','black','orange','coal','frame'],28)
    for j in range(10):
        trim.bolt(p+.213*radial(j*tau/10)+(-Z)*.033,-Z,.016,'polish')
    for s in (-1,1):
        # Cambered diving planes, quarter-chord sweep and turned up winglets.
        rows=[]
        for x,cy,zc,ch,t in ((.185,.303,-2.0,.84,.074),(.552,.34,-2.062,.748,.060),
                 (1.03,.411,-2.232,.54,.047),(1.34,.478,-2.296,.405,.034),
                 (1.414,.543,-2.292,.32,.027),(1.446,.683,-2.226,.23,.021),
                 (1.448,.718,-2.22,.17,.012)):
            rows.append([Vector((s*x,cy+t*sin(a)*(1+.41*cos(a)),zc+ch*.5*cos(a)))
                         for a in seq(0,tau,14)[:-1]])
        rings=armor.grid(rows,['coal','paint','paint','paint','frame','orange'],rev=s==1,close=True)
        armor.face(rings[-1],'orange',s==1)
        # Flush anti-slip transfer on the upper surface of each dive plane.
        def on_plane(x,frac,lift):
            a,b=(1,2) if x<=1.03 else (2,3)
            low,high=rows[a],rows[b]
            ratio=(x-abs(low[0].x))/(abs(high[0].x)-abs(low[0].x))
            angle=math.acos(frac)*14/tau
            j=int(angle)
            qa=low[j].lerp(low[j+1],angle-j)
            qb=high[j].lerp(high[j+1],angle-j)
            return qa.lerp(qb,ratio)+lift*Y
        def plane_label(lo,hi,z1,z2,offset,mat,rect=None):
            xx=seq(hi,lo,8) if s==1 else seq(lo,hi,8)
            trim.grid([[on_plane(x,frac,offset) for x in xx]
                       for frac in seq(z1,z2,3)],mat,rect=rect)
        plane_label(.731,1.231,-.281,.224,.003,'coal')
        plane_label(.802,1.175,-.209,.141,.006,'decals',TILES['step'])
        for x in (1.255,1.289):
            plane_label(x,x+.014,-.843,.731,.004,'ivory')
        # A white line catches the thin trailing edges.
        trim.pipe([row[7] for row in rows[1:]],.010,'ivory',5)
        # Stern-mounted dorsal fairing vents flank a towing loop.
        trim.pipe([(s*.24,.806,-1.52),(s*.28,.897,-1.39),(s*.265,1.024,-.986),
                   (s*.221,1.059,-.676)],.022,'ti',7,1)
    frame.pipe([(-.133,.50,-2.16),(-.135,.71,-2.1),(-.091,.795,-2.062),
                (.091,.795,-2.062),(.135,.71,-2.1),(.133,.50,-2.16)],.035,'frame',9,1)

def build_pressure_sphere():
    p=SPHERE
    # Front-facing acrylic shell. The thick seal/annulus models the edge in
    # section without any inward faces across the pilot's clear aperture.
    angles=seq(.078,pi*.5,20)
    glass.lathe(p,Z,[(RADIUS*sin(a),RADIUS*cos(a)) for a in angles[:-1]]+[(RADIUS,0)],'glass',72)
    glass.lathe(p,Z,[(.0731,.936),(.079,.901),(.132,.887)],'glass',64)
    armor.lathe(p,Z,[(-.176,.962),(-.107,1.000),(-.075,1.007),(-.059,1.006),
          (-.045,.988),(-.026,.988),(-.018,1.009),(.024,1.012),(.039,1.002),
          (.052,1.002),(.074,.985),(.079,.957),(.092,.95),(.097,.925),
          (.106,.907),(.106,.883),(.074,.875),(-.04,.88)],
          ['frame','ti','polish','frame','black','ti','frame','ti','black','ti','ti','coal','seal','seal','polish','black','coal'],64)
    for k in range(40):
        a=(k+.5)*tau/40
        d=radial(a)
        l=p+.968*d+.075*Z
        trim.bolt(l,Z,.017,'coal')
        if k%2==0: trim.bolt(l+.006*Z,Z,.009,'polish')
    for i in range(8):
        a=i*tau/8
        armor.lathe(p,Z,[(-.105,1.001),(-.084,1.022),(.04,1.024),(.079,.99),(.082,.955)],
                  ['black','frame','frame','ti'],3,arc=(a-.058,a+.058))
    # Armoured brow and four optically separate LED clusters. The recesses
    # between the polished reflectors keep their beams individually legible.
    frame.pipe([(-.694,.813,.891),(-.604,1.003,.947),(-.502,1.086,.988),
                (0,1.147,1.018),(.502,1.086,.988),(.604,1.003,.947),
                (.694,.813,.891)],.044,'frame',10,1)
    for s in (-1,1):
        frame.pipe([(s*.59,.827,.66),(s*.55,1.025,.895),(s*.437,1.094,.993)],.031,'frame',8,1)
        trim.pipe([(s*.71,.787,.797),(s*.633,.992,.952),(s*.534,1.076,.922),
                   (s*.28,1.147,.933),(s*.083,1.095,.981)],.019,'black',7,1)
    for k in (-1.5,-.5,.5,1.5):
        cp=Vector((k*.286,1.132-.037*(k*k),1.248-.034*k*k))
        d=nrm((k*.105,-.115,1))
        u,v,_=basis(d)
        armor.lathe(cp,d,[(-.225,.056),(-.20,.090),(-.128,.112),(-.088,.116),
               (-.051,.114),(-.047,.128),(-.015,.130),(.01,.129),
               (.024,.119),(.024,.1),(.012,.094),(-.007,.088),(-.028,.067)],
               ['coal','frame','coal','black','ti','paint','coal','polish','ti','black','polish','polish'],20)
        for j in (-.151,-.121,-.091):
            trim.lathe(cp,d,[(j,.108),(j+.009,.118),(j+.019,.108)],['frame','coal'],14)
        armor.lathe(cp,d,[(-.029,.077),(-.019,.076),(-.018,0)],'frame',16)
        for j in range(7):
            t=cp if j==6 else cp+.049*radial(j*tau/6,u,v)
            trim.lathe(t,d,[(-.019,.025),(-.01,.023),(-.008,.021)],['polish','coal'],8)
            flood.lathe(t,d,[(-.008,.021),(-.002,0)],'flood',8)
        for j in range(6):
            e=radial(j*tau/6,u,v)
            trim.bolt(cp+.109*e+.022*d,d,.008,'coal',5)
        # Wire guard over the eyebrow.
        trim.lathe(cp,d,[(-.055,.129),(.021,.136),(.044,.125)],['frame','ti'],6,arc=(.68,2.46))
    # Acoustic transducer below the glass.
    p=Vector((0,-.811,1.337))
    armor.lathe(p,Z,[(-.361,.151),(-.122,.143),(-.036,.111),(.006,.102),(.016,.09),(.017,0)],
                ['coal','frame','ti','black','seal'],18)
    trim.lathe(p,Z,[(.019,.071),(.020,.064)],'cyan',18)
    trim.bolt(p+.02*Z,Z,.031,'black',10)

build_hull()
build_pressure_sphere()


def propeller(s,fore,tag,p,R,axis):
    # Shaft is local +Z for all four motors, including the aft pair. The aft
    # pair's reversed pitch is in the mesh, never in a transform or scale.
    prop=Part('Prop_'+tag,p,parent='Thruster_'+tag)
    u,v,d=basis(axis)
    prop.lathe(p,d,[(R*a,R*b) for a,b in [(-.235,.17),(-.204,.229),(.09,.228),
        (.123,.199),(.154,.19),(.202,.157),(.243,.084),(.248,0)]],
        ['frame','gold','gold','black','ti','polish','frame'],16)
    prop.bolt(p+.243*R*d,d,R*.068,'gold')
    for b in range(5):
        a0=b*tau/5+.18*(s+fore)
        rows=[]
        for r,c,sweep,pitch,h,relief in ((.166,.124,-.05,.98,.033,-.075),
              (.312,.166,.0,.76,.031,-.045),(.59,.175,.22,.53,.028,.004),
              (.72,.150,.39,.45,.023,.042),(.778,.098,.47,.40,.017,.036),
              (.796,.049,.51,.37,.012,.025)):
            a=a0+s*sweep
            e=radial(a,u,v)
            t=radial(a+.5*pi,u,v)
            cc=t*cos(pitch)+s*d*sin(pitch)
            normal=-s*t*sin(pitch)+d*cos(pitch)
            rows.append([p+R*(r*e+relief*d+c*cos(q)*cc+
                         (h*sin(q)*(1+.28*cos(q))+.023*sin(q)**2)*normal)
                         for q in seq(0,tau,8)[:-1]])
        rings=prop.grid(rows,'gold',close=True)
        prop.face(rings[-1],'gold')

def build_thrusters():
    for s,side in ((1,'L'),(-1,'R')):
        for fore,station in ((1,'F'),(-1,'R')):
            tag=station+side
            front=fore==1
            R=.308 if front else .375
            p=Vector((1.245*s,.063,.609) if front else (1.169*s,-.019,-1.761))
            d=fore*Z
            u,v,_=basis(d)
            pivot=p-(R-.017)*s*X
            nozzle=Part('Thruster_'+tag,pivot)
            # A continuous diffuser cross-section with a polished rounded
            # entry lip, flush composite shroud, inner liner and exit flare.
            profile=[(-.993,.885),(-.94,.923),(-.85,.94),(-.776,.93),(-.685,.937),
                     (-.532,.962),(.304,.985),(.458,.984),(.533,.968),(.591,.988),
                     (.722,1),(.842,.99),(.937,.945),(.961,.896),(.916,.861),(.8,.834),
                     (.538,.812),(.097,.811),(-.487,.824),(-.936,.853),(-.998,.872)]
            nozzle.lathe(p,d,[(R*z,R*r) for z,r in profile],
                     ['ti','frame','black','ti','coal','frame','coal','black','paint',
                      'paint','ti','polish','ti','ti','frame','black','coal','black','coal','ti','ti'],28,loop=True)
            # Shear guards over upper quadrant and hand painted locator arcs.
            apex=.5*pi*fore
            for delta in (-.98,.98):
                nozzle.lathe(p,d,[(-.695*R,.945*R),(-.51*R,.98*R),(.302*R,1.0*R),
                           (.478*R,.995*R),(.578*R,.979*R)],['ti','paint','paint','coal'],
                           4,arc=(apex+delta-.46,apex+delta+.46))
            for k in range(8):
                a=k*tau/8+pi/8
                nozzle.bolt(p+R*(.921*radial(a,u,v)+.953*d),d,.011,'black',5)
            # Sintered cowling hardware. Station numbers follow the curvature
            # of the outside casings. Witness marks continue onto the lip.
            def cowling(offset,angle,radius=1):
                return p+R*(offset*Z+radius*(cos(angle)*s*X+sin(angle)*Y))
            nozzle.grid([[cowling(j,a,1.012) for j in seq(.427*s,-.427*s,4)]
                        for a in seq(.364,.79,5)],'decals',rect=TILES['code'+tag])
            for k in (-1,1):
                for angle in (.211,.92):
                    h=nrm((s*cos(angle),sin(angle),0))
                    nozzle.bolt(cowling(.39*k,angle,1.007),h,.0103,'coal')
            for k in range(3):
                t=-.136-k*.131
                nozzle.grid([[cowling(.127*s,a,.999),cowling(-.434*s,a,.999)]
                               for a in (t-.059,t)],'black')
                nozzle.grid([[cowling(.092*s,a,1.004),cowling(-.402*s,a,1.004)]
                               for a in (t-.017,t)],'ti')
            for a0 in (-.593,-.725,-.857):
                nozzle.grid([[cowling((x+.135*(a-a0))*s,a,.998)
                                for x in (.196,-.26)] for a in (a0,a0+.061)],'ivory')
            for a in (0,pi):
                nozzle.lathe(p,d,[(.718*R,1.009*R),(.837*R,.998*R),(.929*R,.958*R)],
                             ['orange','ivory'],2,arc=(a-.071,a+.071))
            # Shallow castellated relief machined onto each motor hub.
            for a in seq(0,tau,5)[:-1]:
                pt=p+R*(.176*radial(a,u,v)-.796*d)
                nozzle.bolt(pt,-d,.011,'ti',5)
            # Teardrop drive unit and three twisted stationary guide vanes.
            nozzle.lathe(p,d,[(R*z,R*r) for z,r in ((-.951,0),(-.845,.121),(-.612,.218),
                         (-.282,.247),(-.14,.207),(-.125,.146),(.266,.131))],
                         ['frame','ti','coal','frame','ti','polish'],14)
            for a in (0,tau/3,2*tau/3):
                row=[]
                for r,zh,beta,h in ((.174,-.446,.0,.063),(.52,-.491,.118,.049),(.86,-.632,.175,.042)):
                    e=radial(a+beta,u,v)
                    t=radial(a+beta+pi/2,u,v)
                    row.append([p+R*(e*r+t*h*sin(f)+d*(zh+.194*cos(f))) for f in seq(0,tau,6)[:-1]])
                nozzle.grid(row,'ti',close=True)
            propeller(s,fore,tag,p+R*.32*d,R,d)
            # A recessed saddle, pivot bearing and triangular braced arm.
            base=p-s*X*(R-.004)
            axis=s*X
            frame.lathe(base,axis,[(-.414,.134),(-.245,.124),(-.107,.109),(-.075,.125),(-.028,.117),(.023,.085)],
                        'frame',12)
            trim.lathe(base,axis,[(-.102,.12),(-.085,.133),(-.043,.132),(-.028,.117)],['coal','ti','black'],12)
            for q in (-1,1):
                frame.pipe([base+q*.137*Z-.025*Y,base-s*.127*X+q*.227*Z-.049*Y,
                       base-s*.255*X+q*.366*Z-.143*Y],.033,'frame',7)
            if front:
                lamp=port if s==1 else stbd
                o=lamp.pivot
                armor.lathe(o,Y,[(-.167,.08),(-.103,.099),(-.083,.094),(-.047,.079),(-.041,.069)],
                              ['coal','frame','ti','coal'],14)
                lamp.lathe(o,Y,[(-.044,.067),(-.011,.071),(.027,.052),(.041,0)],
                           'port' if s==1 else 'stbd',14)
                # Bridge above the pivot. The navigation lamp stays fixed as
                # the shroud vectors around the transverse axis.
                frame.pipe([o-.079*Y+.009*s*X,o-.081*Y-.156*s*X,
                            o-.121*Y-.244*s*X,o-.181*Y-.297*s*X],.026,'frame',7,1)
                trim.pipe([o-.045*Y,o-.029*Y-.115*s*X,.922*s*X+.357*Y+.555*Z],
                          .008,'wire',6,1)
                for q in (-1,1):
                    trim.pipe([o-.079*Y+q*.072*Z,o+.044*Y+q*.079*Z,o+.061*Y+.033*s*X+q*.042*Z,
                               o+.063*Y+.042*s*X],.007,'ti',6,1)
            else:
                trim.pipe([p-.138*s*X+.285*Y+.07*Z,p-.297*s*X+.292*Y+.213*Z,
                    p-.488*s*X+.207*Y+.305*Z,p-.524*s*X+.074*Y+.44*Z],.025,'black',7,1)
                trim.pipe([p-.141*s*X+.257*Y+.11*Z,p-.282*s*X+.274*Y+.243*Z,
                    p-.457*s*X+.186*Y+.322*Z,p-.506*s*X+.069*Y+.46*Z],.012,'orange',6,1)
build_thrusters()


def pressure_bottle(p,r,length,axis=Z,main=True):
    u,v,w=basis(axis)
    f=length*.5-r
    profile=[(-f-r,.0),(-f-.895*r,.468*r),(-f-.68*r,.73*r),(-f-.37*r,.934*r),
             (-f,r),(f,r),(f+.36*r,.94*r),(f+.67*r,.745*r),(f+.88*r,.47*r),(f+r,.29*r)]
    armor.lathe(p,w,profile,'ti' if main else 'frame',18 if main else 14)
    for k in (-1,1):
        x=k*f*.688
        armor.lathe(p,w,[(x-.042,r*.997),(x-.032,r+.012),(x+.032,r+.012),(x+.042,r*.997)],
                    ['polish','coal','polish'],14)
        if main:
            trim.lathe(p,w,[(k*f-.024,r+.001),(k*f+.024,r+.001)],'orange',18)
    o=p+w*(f+r)
    trim.lathe(o,w,[(-.018,r*.293),(.009,r*.303),(.017,r*.244),(.045,r*.237),(.05,r*.17),(.082,r*.17)],
               ['frame','gold','gold','black','ti'],10)
    trim.bolt(o+w*.081,w,r*.174,'black',8)
    return o+.059*w

def build_chassis():
    for s in (-1,1):
        # Two long machined pontoons, ascending at both ends on swept arcs.
        x=s*.765
        path=[(s*.553,-.58,-2.247),(s*.67,-.831,-2.166),(x,-1.049,-1.863),
              (x,-1.091,-1.656),(x,-1.091,1.075),(x,-1.034,1.315),
              (s*.73,-.76,1.57),(s*.641,-.64,1.545)]
        frame.pipe(path,.052,'frame',10,1)
        # Replaceable elastomer runner with a silver edge, visible in profile.
        rows=[]
        for z,h,w,d in [(-1.859,-1.037,.034,.038),(-1.657,-1.09,.072,.065),
                (-1.412,-1.092,.085,.068),(.835,-1.092,.085,.068),
                (1.083,-1.088,.079,.065),(1.291,-1.021,.048,.04)]:
            rows.append([Vector((x+w*cos(a),h+d*sin(a),z)) for a in seq(0,tau,12)[:-1]])
        armor.grid(rows,['ti','frame','black','frame','ti'],close=True)
        trim.pipe([(x+s*.077,-1.072,-1.66),(x+s*.087,-1.076,-1.37),
                   (x+s*.087,-1.077,.866),(x+s*.076,-1.068,1.079)],.012,'ti',6)
        frame.pipe([(s*.587,-.608,-2.28),(s*.87,-.617,-2.079),(s*1.041,-.63,-1.746),
                    (s*1.107,-.665,-1.426),(s*1.107,-.665,.321),
                    (s*1.032,-.645,.686),(s*.827,-.564,.898)],.035,'frame',8,1)
        for z in (-1.49,-.285,.748):
            frame.pipe([(s*.394,-.411,z-.285),(s*.734,-.803,z-.095),
                       (x,-1.087,z),(s*1.098,-.66,z+.068)],.037,'frame',8,1)
            trim.spindle((x,-1.086,z-.063),(x,-1.086,z+.063),.077,'frame',9)
            trim.bolt((x+s*.074,-1.086,z),s*X,.024,'ti')
        # Open structure around the stern. Brackets carry the two pressure
        # bottles, but leave their polished convex ends exposed from behind.
        frame.pipe([(s*.631,-.704,-2.255),(s*.82,-.578,-2.301),
                    (s*.799,.278,-2.26),(s*.633,.429,-2.06),(s*.45,.492,-1.829)],.046,'frame',9,1)
        frame.pipe([(s*.666,-.613,-2.259),(s*.693,-.611,-1.72),
                   (s*.574,-.399,-1.447),(s*.565,-.294,-1.404)],.037,'frame',7,1)
        frame.pipe([(s*.518,-.531,-1.834),(s*.694,-.139,-1.502),
                   (s*.976,-.153,-1.093),(s*1.014,-.212,-.724),
                   (s*1.012,-.213,.202),(s*.973,-.117,.574)],.038,'frame',8,1)
        o=pressure_bottle(Vector((s*.845,-.512,-.642)),.191,2.698,-Z)
        p=pressure_bottle(Vector((s*.442,-.698,-.974)),.128,1.965,-Z,False)
        trim.pipe([o,o-.087*Z,(s*.757,-.365,-2.203),(s*.593,-.212,-2.184),
                   (s*.416,-.12,-2.045)],.026,'braid',8,2)
        trim.pipe([p,p-.076*Z,(s*.36,-.695,-2.145),(s*.26,-.521,-2.254),
                   (s*.274,-.257,-2.302)],.018,'orange',7,1)
        # External loom with contrasting helical armour.
        guides=[Vector((s*1.065,-.423,-1.44)),Vector((s*1.079,-.427,-1.327)),
                Vector((s*1.097,-.417,-1.075)),Vector((s*1.079,-.362,-.388)),
                Vector((s*1.099,-.398,-.032)),Vector((s*1.017,-.404,.259))]
        trim.pipe(guides,.026,'braid',9,2)
        for u in range(2):
            trim.pipe([g+Vector((-.014*s,.054+u*.036,-.035*u)) for g in guides],.013,
                          'wire' if u else 'orange',6,1)
        for z in (-1.21,-.925,-.14,.087):
            trim.pipe([(s*.99,-.49,z),(s*1.115,-.448,z),(s*1.128,-.274,z),
                       (s*.983,-.244,z)],.012,'ti',6,1)
        # Saddle cap and service stencil.
        face=s*X
        a=Vector((s*1.04,-.52,-.632))
        trim.label(a,-s*Z,Y,.681,.122,'depth')
        for z in (-1.438,.134):
            trim.bolt((s*1.048,-.531,z),face,.032,'polish')
        trim.pipe([(s*.802,-.409,.692),(s*.837,-.373,.916),(s*.764,-.372,1.17),
                   (s*.623,-.421,1.333)],.022,'black',7,1)
    frame.pipe([(-.737,-.558,-2.276),(-.56,-.538,-2.371),(0,-.506,-2.439),
                (.56,-.538,-2.371),(.737,-.558,-2.276)],.044,'frame',9,1)
    frame.pipe([(-.805,.232,-2.254),(-.585,.383,-2.29),(-.305,.469,-2.313),
                (.305,.469,-2.313),(.585,.383,-2.29),(.805,.232,-2.254)],.034,'frame',8,1)
    for z in (-1.6,.851):
        frame.pipe([(-.77,-1.08,z),(-.61,-.966,z),(.61,-.966,z),(.77,-1.08,z)],.041,'frame',8,1)
    # Aft data plate and pressure-rated connectors below the release.
    p=Vector((0,-.385,-2.405))
    armor.panel(p,-X,Y,.746,.197,.062,[(-.16,.03),(-.062,0),(.017,0),(.034,.019)],'coal',3,True,True)
    trim.label(p-.036*Z,-X,Y,.601,.112,'logoW')
    for s in (-1,1):
        trim.bolt(p-.032*Z+s*.332*X,-Z,.017,'polish')
        for i in range(2):
            q=Vector((s*(.47+.139*i),-.268,-2.272))
            trim.lathe(q,-Z,[(-.309,.067),(-.043,.065),(-.035,.058),(.017,.055),(.026,.047),(.03,0)],
                          ['frame','ti','gold','coal','black'],10)
            trim.pipe([q-.025*Z,q-.101*Z,q-.124*Z+.1*Y-s*.036*X,q-.07*Z+.232*Y-s*.126*X,
                       q+.128*Z+.319*Y-s*.164*X],.019,'wire' if i else 'black',7,1)
build_chassis()


def build_arm(s):
    anchor=Vector((s*.682,-.563,1.071))
    elbow=Vector((s*1.039,-.791,1.55))
    wrist=Vector((s*.879,-.486,2.056))
    reach=nrm((-s*.317,.435,1))
    arm=Part('Arm_'+('L' if s>0 else 'R'),anchor)
    frame.spindle(anchor-Z*.255,anchor+Z*.044,.152,'frame',14)
    def hinge(p,axis,r):
        d=nrm(axis)
        arm.lathe(p,d,[(a*r,b*r) for a,b in ((-1,0),(-1,.57),(-.872,.74),(-.791,.904),
               (-.543,.912),(-.475,1),(.476,1),(.535,.934),(.809,.907),(.872,.721),
               (.956,.659),(.994,.535),(.999,0))],
               ['frame','ti','coal','paint','black','frame','black','paint','coal','ti','polish','coal'],12)
        for q in (-1,1): arm.bolt(p+q*r*d,q*d,r*.341,'gold')
    hinge(anchor,s*X,.153)
    hinge(elbow,s*X,.127)
    hinge(wrist,s*X,.088)
    # Tapered, fluted load arms. Cylinders and rods occupy their own parallel
    # axes so both stages of the actuator read even near the closed position.
    for j,(a,b,r0) in enumerate(((anchor,elbow,.112),(elbow,wrist,.091))):
        u,v,w=basis(b-a)
        L=(b-a).length
        rows=[]
        for t,r,h in ((.05,.74,.833),(.183,1,1),(.246,.992,.99),(.286,.99,.97),
                      (.655,.747,.719),(.819,.678,.731),(.93,.711,.715)):
            rows.append([a+t*L*w+r0*(u*r*cos(k)+v*h*sin(k))
                         for k in seq(0,tau,10)[:-1]])
        arm.grid(rows,['frame','ti','black','paint','coal','frame'],close=True)
        # Paired polished piston rods with forked end trunnions.
        for q in (-1,1):
            pt=a+q*u*(r0*.942)+v*.044
            arm.lathe(pt,w,[(L*t,r) for t,r in ((.069,.026),(.16,.034),(.475,.034),
                   (.516,.04),(.576,.04),(.61,.022),(.879,.021),(.966,.029))],
                   ['ti','coal','gold','ti','black','polish','frame'],8)
        for i in range(2):
            pt=a+(.342+.069*i)*L*w
            arm.lathe(pt,w,[(0,r0*(.985-.05*i)),(.017,r0*(.975-.05*i))],'ivory',10)
    # Flexible return lines pass over the elbow in a generous bend radius.
    points=[anchor+Vector((s*.111,.023,-.082)),anchor+Vector((s*.162,.11,.074)),
            Vector((s*1.216,-.564,1.312)),Vector((s*1.24,-.688,1.562)),
            Vector((s*1.224,-.593,1.803)),Vector((s*1.067,-.469,1.95)),
            wrist+Vector((s*.069,.089,.052))]
    arm.pipe(points,.024,'braid',10,2)
    arm.pipe([p+Vector((-.033*s,.023,.003)) for p in points],.012,'orange',6,1)
    arm.pipe([anchor+Vector((-.104*s,-.078,-.07)),Vector((s*.725,-.896,1.398)),
              Vector((s*.947,-.957,1.652)),Vector((s*.886,-.77,1.816)),
              wrist+Vector((-.034*s,-.051,0))],.016,'black',6,1)
    u0,v0,w=basis(reach)
    u=radial(s*.723,u0,v0)
    v=w.cross(u)
    arm.lathe(wrist,w,[(.017,.075),(.069,.091),(.086,.099),(.132,.098),(.14,.088),
              (.176,.092),(.184,.094),(.226,.098),(.241,.088),(.249,.068),(.25,0)],
              ['frame','polish','coal','ti','black','gold','paint','ti','frame','coal'],14)
    for i in range(8):
        a=i*tau/8
        arm.bolt(wrist+.095*radial(a,u,v)+.232*w,w,.009,'black',5)
    # Crimped line ferrules and torque marks at the two oil ports.
    for a,b in ((points[0],points[1]),(points[-1],points[-2])):
        tangent=nrm(b-a)
        arm.lathe(a,tangent,[(-.019,.032),(.009,.033),(.024,.029),(.032,.032),(.065,.032),
              (.072,.027),(.081,.027)],['frame','gold','polish','ti','black','gold'],8)
    for p,r in ((anchor,.153),(elbow,.127),(wrist,.088)):
        for a in seq(pi/3,tau+pi/3,6)[:-1]:
            q=p+s*X*r+r*.465*radial(a,Y,Z)
            arm.bolt(q,s*X,r*.079,'ti',5)
    # Status light on the coupler next to each hydraulic gripper.
    arm.lathe(wrist,w,[(.154,.090),(.161,.091)],'cyan',14)
    # Two opposing, curved gripper fingers with a negative-rake, serrated
    # contact face and independently modelled bushings, pads and teeth.
    for q in (-1,1):
        hinge_c=wrist+.252*w+q*.066*u
        arm.lathe(hinge_c,v,[(-.047,0),(-.047,.039),(-.034,.048),(.034,.048),(.047,.039),(.047,0)],
                  ['frame','polish','coal','ti','ti'],10)
        for f in (-1,1):
            arm.bolt(hinge_c+.047*f*v,f*v,.024,'gold')
        rows=[]
        for t,dist,breadth,thick in ((.23,.062,.041,.031),(.278,.084,.04,.032),
                   (.340,.136,.034,.031),(.392,.158,.031,.031),(.437,.154,.029,.029),
                   (.508,.121,.027,.026),(.581,.078,.022,.023),(.615,.052,.015,.018),
                   (.625,.039,.006,.012)):
            mid=wrist+w*t+u*(q*dist)
            rows.append([mid+breadth*xx*u+thick*yy*v for xx,yy in
                    ((1,.67),(.68,1),(-.68,1),(-1,.67),(-1,-.67),(-.68,-1),(.68,-1),(1,-.67))])
        rings=arm.grid(rows,['frame','ti','ti','orange','ti','polish','frame','black'],close=True)
        arm.face(rings[-1],'black')
        arm.face(rings[0],'frame',rev=True)
        for i in range(6):
            t=.442+i*.026
            ds=.128-i*.014
            o=wrist+t*w+q*ds*u
            # triangular hardened carbide inserts
            ring=[[o+v*f*.021+.014*q*u-.012*w,o+v*f*.021-.024*q*u-.006*w,
                   o+v*f*.021+.002*q*u+.013*w] for f in (-1,1)]
            faces=arm.grid(ring,'ti',rev=q<0,close=True)
            arm.face(faces[0],'coal',rev=q>0)
            arm.face(faces[1],'coal',rev=q<0)
        arm.pipe([wrist+.187*w+.066*q*u-.056*v,hinge_c-.071*v,
                  wrist+.387*w+q*.152*u-.024*v],.012,'frame',6)
for sign in (1,-1): build_arm(sign)


def cabin_structure():
    c=cockpit
    p=SPHERE
    # Interior lining, then a finely turned retainer facing the pilot.
    c.lathe(p,Z,[(-1.18,0),(-1.16,.367),(-1.055,.491),(-.85,.706),(-.61,.807),
                    (-.375,.874),(-.213,.896),(-.069,.913),(.036,.906),(.113,.89)],
            ['coal','seat','strap','frame','coal','strap','coal','frame','black'],36,rev=True)
    c.lathe(p,Z,[(-.04,.886),(.054,.862),(.069,.846),(.065,.811),(.079,.792),(.092,.79),
                   (.094,.768),(.109,.758),(.115,.744),(.139,.738),(.161,.744),(.171,.765),
                   (.165,.814),(.118,.879)],
            ['strap','ti','frame','black','ti','ti','frame','black','coal','polish','seal','seal','black'],56,rev=True)
    for k in range(32):
        a=tau*(k+.5)/32
        offset=radial(a)
        c.bolt(p+.827*offset+.065*Z,-Z,.016,'ti' if k%2 else 'black')
        if k%2==0: c.bolt(p+.828*offset+.061*Z,-Z,.008,'polish',5)
    for k in (0,1,2,5,6,7,8,9,10,13,14,15):
        a=tau*k/16
        c.lathe(p,Z,[(.107,.754),(.107,.749)],'cyan' if k%4 else 'amber',4,arc=(a+.035,a+.305),rev=True)
    # Curved seat tub, removable cushions, harness with fall arrest buckles.
    c.panel((0,.025,.122),X,Y,.588,.869,.162,[(-.095,.063),(-.037,0),(.059,0),(.082,.036)],
            ['frame','coal','strap'],4,True,True)
    c.panel((0,.106,.204),X,Y,.422,.545,.122,[(-.027,.028),(.021,0),(.058,.024)],
            ['strap','seat'],4)
    c.panel((0,.408,.217),X,Y,.439,.242,.083,[(-.086,.029),(-.032,0),(.052,0),(.082,.028)],
            ['frame','strap','seat'],5,True,True)
    c.label((0,.409,.301),X,Y,.299,.056,'logoW')
    c.panel((0,-.391,.456),X,-Z,.523,.62,.135,[(-.162,.059),(-.092,0),(.006,0),(.034,.043)],
            ['frame','strap','seat'],4,True,True)
    for s in (-1,1):
        c.pipe([(s*.18,-.495,.711),(s*.329,-.306,.539),(s*.31,.184,.233),
                (s*.269,.478,.167),(s*.134,.528,.158)],.038,'ti',8,1)
        c.pipe([(s*.138,.361,.192),(s*.161,.319,.311),(s*.113,.155,.324),
                (s*.168,-.233,.276),(s*.135,-.346,.453)],.027,'black',7,1)
        c.panel((s*.122,.122,.326),X,Y,.071,.081,.017,[(-.018,0),(.017,0),(.024,.007)],
                 ['ti','frame'],2)
        c.bolt((s*.122,.122,.35),Z,.022,'orange',7)
        c.pipe([(s*.31,.38,.21),(s*.498,.542,.485),(s*.527,.624,.874),
                  (s*.541,.711,1.088)],.038,'frame',8,1)
        # Pilots' vertical handholds lean around the arc of the viewport.
        grip=[(s*.712,-.232,1.123),(s*.711,-.168,1.003),(s*.708,-.126,.97),
              (s*.723,.287,.962),(s*.693,.376,.987),(s*.676,.478,1.119)]
        c.pipe(grip,.027,'orange',9,1)
        a,b=Vector(grip[2]),Vector(grip[3])
        c.spindle(a.lerp(b,.077),a.lerp(b,.908),.032,'coal',10)
        for t in (.096,.174,.787,.872):
            c.spindle(a.lerp(b,t),a.lerp(b,t+.028),.033,'ti' if t<.1 or t>.87 else 'black',9,0)
        for v in (grip[0],grip[-1]):
            c.lathe(v,-Z,[(-.06,.062),(.006,.065),(.02,.058),(.025,.033)],
                    ['frame','ti','coal'],10)
        # Comms and power looms above the sightline.
        for k in range(2):
            c.pipe([(s*.484,.436+.053*k,.419),(s*.683,.408+.044*k,.699),
                    (s*.698,.499+.049*k,1.003),(s*.607,.595+.036*k,1.121),
                    (s*.282,.772+.029*k,1.209)],.014,'wire' if k else 'black',6,1)
        c.pipe([(s*.707,-.337,1.111),(s*.683,-.439,.893),(s*.452,-.542,.746),
                (s*.346,-.538,.331)],.038,'frame',8,1)

def console_panel(s):
    c=cockpit
    angle=s*radians(27)
    tilt=radians(29 if s else 32)
    u=Vector((-cos(angle),0,sin(angle)))
    v=Vector((sin(angle)*sin(tilt),cos(tilt),cos(angle)*sin(tilt)))
    normal=u.cross(v)
    p=Vector((s*.397,-.176 if s else -.166,1.083 if s else 1.167))
    w,h=(.341,.301) if s else (.455,.324)
    a,b=(.281,.219) if s else (.392,.242)
    c.panel(p,u,v,w,h,.043,[(-.114,.036),(-.081,.009),(-.033,0),(-.008,0),
                     (.0,.007),(.004,.016),(.004,.025)],
            ['frame','coal','black','frame','ti','coal'],4,True,True)
    c.panel(p+.004*normal,u,v,a+.023,b+.023,.018,[(0,0),(.009,.003),(.013,.01)],
            ['black','seal'],3,True)
    c.label(p+.018*normal,u,v,a,b,{1:'depthLCD',0:'sonar',-1:'hullLCD'}[s],'lcd')
    # Flush captive screws and an orange pull tab under the centre display.
    for i in (-1,1):
        for j in (-1,1):
            cp=p+u*i*(w/2-.023)+v*j*(h/2-.026)+.005*normal
            c.bolt(cp,normal,.008,'ti')
            c.bolt(cp+.0028*normal,normal,.0038,'black',5)
        cp=p+i*u*(w*.5-.021)
        c.spindle(cp-v*.061,cp+v*.061,.0075,'frame',6,0)
        c.bolt(cp+.021*u*i,normal,.007,'cyan' if i>0 else 'amber')
    # Tactile membrane keys, with light pipes visible from a grazing angle.
    for k in range(7 if s else 9):
        x=(k-(3 if s else 4))*.038
        cp=p+u*x-v*(h*.5-.021)+normal*.006
        c.panel(cp,u,v,.028,.012,.005,[(-.001,0),(.004,0)],'black',1)
        if k%3!=1:
            c.spindle(cp+normal*.005-.008*u,cp+normal*.005+.008*u,.0021,'amber' if k==0 else 'cyan',5,0)
    c.label(p-.115*normal,-u,v,.119 if s else .225,.059 if s else .041,'warning' if s else 'logoW')
    for j in range(4):
        q=p-.116*normal+v*(.051+j*.014)
        c.spindle(q-.107*u,q+.107*u,.004,'black',5,0)
    for i in (-1,1):
        c.pipe([p-.093*normal+u*.104*i-.061*v,p-.139*normal+u*.113*i-.156*v,
                p-.065*normal+u*.133*i-.266*v],.017,'black',7,1)

def overhead_panel():
    c=cockpit
    u=-X
    v=nrm((0,.92,-.392))
    n=u.cross(v)
    p=Vector((0,.661,1.317))
    c.panel(p,u,v,.883,.184,.057,[(-.108,.04),(-.071,0),(-.017,0),
                (-.008,.007),(-.003,.011),(0,.02)],['frame','coal','frame','ti','coal'],4,True,True)
    c.label(p+n*.003+v*.014,u,v,.326,.062,'upper','lcd')
    for s in (-1,1):
        c.pipe([(s*.38,.625,1.33),(s*.489,.695,1.214),(s*.491,.757,1.067)],
               .033,'ti',8,1)
        for k in range(4):
            o=p+u*s*(.211+k*.055)
            c.lathe(o,n,[(0,.018),(.007,.02),(.014,.015),(.015,0)],['ti','frame','black'],8)
            t=o+.046*n+v*(-.019 if k!=1 else .024)
            c.spindle(o+n*.009,t,.006,'polish',6,0)
            c.bolt(t,n,.010,'orange' if k==1 else 'ivory',7)
            c.bolt(o+v*.041,n,.008,'cyan' if k!=1 else 'amber',7)
        c.pipe([p+s*.18*u+v*.049,p+s*.18*u+v*.037+.055*n,
                p+s*.18*u-v*.033+.052*n,p+s*.18*u-v*.051],.008,'orange',6,1)
        c.bolt(p+.417*s*u,n,.009,'polish')
    c.label(p-v*.053+n*.001,u,v,.346,.027,'bearing','lcd')
    c.label(p-.111*n,-u,v,.64,.113,'logoW')

def build_control_stick():
    c=cockpit
    p=Vector((-.425,-.269,.844))
    stick=Part('Joystick_Main',p,parent='CockpitInterior')
    c.lathe(p,Y,[(-.145,.096),(-.059,.103),(-.035,.101),(-.008,.085),(-.005,.068),(-.012,.061)],
            ['coal','frame','ti','coal','black'],16)
    c.lathe(p,Y,[(-.031,.101),(-.022,.097)],'amber',16)
    # Spring boot, thumb ledge, sculpted sloping grip and guarded red hat.
    stick.orb(p,(.063,.063,.061),'frame',12,6,Y)
    stick.lathe(p,Y,[(.01,.064),(.026,.06),(.033,.044),(.044,.052),(.055,.036),
             (.062,.043),(.073,.034),(.083,.034),(.092,.03)],'black',12)
    rows=[]
    for x,y,z,rx,rz in ((0,.073,0,.035,.036),(.001,.102,.001,.047,.043),
            (.004,.117,-.004,.05,.045),(.006,.133,-.011,.035,.039),
            (.005,.182,-.021,.032,.039),(.004,.22,-.024,.036,.046),
            (.012,.245,-.019,.054,.058),(.016,.273,-.021,.062,.061),
            (.018,.296,-.041,.058,.046),(.017,.31,-.042,.044,.036)):
        rows.append([p+Vector((x+rx*cos(a),y,z-rz*sin(a))) for a in seq(0,tau,12)[:-1]])
    rings=stick.grid(rows,['frame','ti','coal','black','black','coal','frame','coal','frame'],close=True)
    stick.face(rings[-1],'coal')
    d=nrm((0,.687,-.727))
    o=p+Vector((.026,.295,-.075))
    stick.lathe(o,d,[(-.013,.029),(.003,.029),(.011,.024),(.015,.023),(.019,.019),(.02,0)],
                ['black','ti','red','red','red'],12)
    stick.bolt(p+Vector((-.023,.284,-.075)),d,.012,'amber',8)
    stick.pipe([p+Vector((0,.248,.027)),p+Vector((0,.229,.05)),
               p+Vector((0,.192,.048)),p+Vector((0,.18,.015))],.009,'orange',7,1)
    for i in range(3):
        stick.pipe([p+Vector((-.028,.15+i*.022,-.033)),p+Vector((.001,.151+i*.022,-.059)),
                    p+Vector((.036,.15+i*.022,-.034))],.006,'strap',6,1)
    # Redundant trim lever on the opposite side.
    base=Vector((.464,-.27,.79))
    c.lathe(base,X,[(-.065,0),(-.065,.07),(-.053,.081),(.044,.081),(.06,.072),(.06,0)],
             ['frame','ti','coal','frame','frame'],12)
    c.spindle(base,base+Y*.172+Z*.031,.019,'polish',8)
    c.lathe(base+Y*.163+Z*.028,X,[(-.091,0),(-.091,.025),(-.084,.032),(-.056,.034),
            (-.047,.037),(.058,.037),(.069,.032),(.085,.03),(.085,0)],
            ['coal','orange','orange','ti','black','ti','orange','coal'],10)

def build_cockpit():
    cabin_structure()
    c=cockpit
    # Instrument carrier follows the cockpit's wraparound arc.
    q=[(-.73,-.394,.751),(-.559,-.371,1.073),(-.29,-.382,1.203),
       (.29,-.382,1.203),(.559,-.371,1.073),(.73,-.394,.751)]
    c.pipe(q,.085,'coal',10,1)
    c.pipe([Vector(v)-.055*Y-.082*Z for v in q],.022,'ti',7,1)
    for s in (-1,0,1): console_panel(s)
    overhead_panel()
    for s in (-1,1):
        # Outboard switch consoles and illuminated analogue encoders.
        p=Vector((s*.606,-.188,.912))
        u=nrm((-1,0,s*1.47))
        v=nrm((s*.403,.885,.273))
        n=u.cross(v).normalized()
        c.panel(p,u,v,.245,.326,.043,[(-.103,.033),(-.071,0),(-.018,0),
                     (-.007,.008),(0,.013)],['coal','frame','ti','coal'],3,True,True)
        c.label(p+.101*v+.002*n,u,v,.194,.041,'left' if s==1 else 'right','lcd')
        for j in (-1,1):
            t=p+u*j*.05+.02*v
            c.lathe(t,n,[(0,.04),(.009,.04),(.01,.033),(.023,.031),(.035,.028),(.037,0)],
                    ['frame','amber' if j==1 else 'cyan','black','ti','coal'],12)
            c.spindle(t+.038*n,t+.038*n+.021*v+.008*s*u,.0024,'ivory',5,0)
        for k in range(4):
            t=p+u*(k-1.5)*.044-v*.061
            c.bolt(t,n,.015,'black',8)
            c.bolt(t+.007*n,n,.010,'cyan' if k<2 else 'amber',8)
        c.label(p-.111*v+.002*n,u,v,.183,.029,'rules')
        c.pipe([(s*.464,-.472,1.092),(s*.441,-.337,.88),(s*.454,-.315,.712),
                (s*.348,-.372,.445)],.061,'coal',9,1)
    build_control_stick()
build_cockpit()



def inspection_hardware():
    # Spring-loaded emergency release, multi-pin wet mate and alignment marks.
    p=Vector((0,.082,-2.49))
    for a in seq(0,tau,6)[:-1]:
        t=p-.071*Z+.114*radial(a)
        trim.bolt(t,-Z,.012,'polish',6)
    trim.lathe(p,-Z,[(.069,.081),(.079,.077),(.083,.061),(.078,.05),(.079,0)],
               ['frame','polish','black','coal'],18)
    for a in seq(0,tau,5)[:-1]:
        trim.bolt(p-.08*Z+.031*radial(a),-Z,.009,'gold',6)
    for s in (-1,1):
        # Brushed steel guards around the yawed rear struts.
        for z in (-1.617,-.558,.216):
            t=Vector((s*1.107,-.663,z))
            trim.lathe(t,Z,[(-.04,.034),(-.031,.041),(.029,.041),(.039,.034)],
                       ['ti','coal','ti'],8)
        # Coiled line to the trim tank. A heavy braided hose carries the
        # feed to a pair of quick-disconnects in the aft frame.
        pts=[(s*.26,-.588,-2.301),(s*.226,-.753,-2.219),(s*.471,-.842,-2.19),
             (s*.641,-.689,-2.069),(s*.671,-.534,-1.904),(s*.612,-.543,-1.704)]
        trim.pipe(pts,.021,'braid',8,1)
        for i in (0,-1):
            anchor=Vector(pts[i])
            d=nrm(Vector(pts[1 if i==0 else -2])-anchor)
            trim.lathe(anchor,d,[(-.037,.043),(.001,.044),(.019,.034),(.036,.033),
                       (.041,.025),(.062,.024)],['frame','ti','gold','coal','ti'],8)
        # The fold-out dome inspection lugs have split pins and protective
        # glass beads (the two lower pins are also external reference marks).
        for ang in (.555,-.519):
            v=Vector((s*cos(ang),sin(ang),0))
            pt=SPHERE+v*.963+Z*.057
            trim.lathe(pt,Z,[(-.028,.054),(.03,.054),(.04,.048),(.043,.042),
                         (.053,.037),(.056,0)],['frame','ti','black','seal','seal'],12)
            for k in (-1,1):
                trim.bolt(pt+k*.035*X+.043*Z,Z,.008,'polish',5)
            if ang<0:
                trim.lathe(pt,Z,[(.057,.022),(.061,.019),(.061,0)],['ti','cyan'],10)
        # Four radial chamfered clamps hold the main seal in compression.
        for q in (-1,1):
            t=(.632 if s==1 else pi-.632)*q
            trim.lathe(SPHERE,Z,[(.076,.989),(.102,.983),(.113,.924),(.106,.91)],
                        ['frame','ti','frame'],4,arc=(t-.043,t+.043))
            cp=SPHERE+radial(t)*.953+.107*Z
            trim.bolt(cp,Z,.021,'frame',8)
            trim.bolt(cp+.007*Z,Z,.012,'polish')
        # Wrist tether and exposed knurled swivel rings.
        arm=parts['Arm_'+('L' if s==1 else 'R')]
        p=Vector((s*.879,-.486,2.056))
        n=nrm((-s*.317,.435,1))
        u,v,_=basis(n)
        for a in seq(0,tau,18)[:-1]:
            arm.lathe(p,n,[(.089,.099),(.094,.103),(.126,.103),(.132,.098)],
                      ['frame','ti','frame'],1,arc=(a,a+.104))
        t=Vector((s*1.013,-.498,1.903))
        arm.pipe([t,t-.03*s*X+.083*Y+.078*Z,p+.101*Y+.122*Z,
                  p+.061*n+.04*Y+.033*Z],.011,'wire',6,1)
        # Closely spaced conductive bands pick up warm cabin spill.
        c=cockpit
        for h in (.172,.26):
            x=s*(.708+.015*(h+.126)/.413)
            c.lathe((x,h,.965),Y,[(-.016,.031),(-.014,.034),(-.003,.034),(.001,.03)],
                    ['black','frame','black'],9)
        for k in range(5):
            a=(.453+.078*k)
            d=Vector((s*cos(a),sin(a),0))
            pt=SPHERE+d*.795+.087*Z
            c.bolt(pt,-Z,.0085,'amber' if k==3 else 'ice',5)
    # Recessed autopilot controls under the sonar pedestal. All the moving
    # parts of the hand controller stay clear of the central MFD.
    c=cockpit
    u=-X
    v=nrm((0,.719,.695))
    n=u.cross(v)
    p=Vector((0,-.341,1.018))
    c.panel(p,u,v,.521,.132,.029,[(-.071,.02),(-.046,0),(-.009,0),
            (-.004,.004),(0,.01)],['frame','coal','ti','coal'],3,True,True)
    for s in (-1,1):
        for k in range(2):
            t=p+.009*n+u*s*(.146+k*.069)
            c.lathe(t,n,[(-.01,.031),(-.004,.033),(.006,.029),(.011,.025),
                    (.031,.022),(.035,.021),(.038,0)],
                    ['coal','ti','black','frame','ti','coal'],10)
            c.spindle(t+.038*n,t+.038*n+.015*v+.005*s*u,.0025,'amber' if k else 'cyan',5,0)
    c.label(p+.002*n+.008*v,u,v,.211,.039,'rules')
    for i in range(7):
        p0=p+u*(i-3)*.029-v*.031+n*.004
        c.panel(p0,u,v,.022,.012,.004,[(0,0),(.006,0)],
                'cyan' if i<3 else 'amber' if i==5 else 'black',1)
    # Damped wire guards surrounding the emergency pressure toggles.
    for s in (-1,1):
        t=Vector((s*.396,.647,1.298))
        c.pipe([t+.036*Y+.016*Z,t+.029*Y-.04*Z,t-.037*Y-.025*Z,
                 t-.045*Y+.044*Z],.008,'orange',6,1)
        c.pipe([(s*.582,.568,1.155),(s*.521,.57,1.257),(s*.449,.592,1.302),
                (s*.387,.632,1.351)],.013,'braid',7,1)
inspection_hardware()

def check_build():
    verts=[]
    tris=0
    for part in parts.values():
        obj=part.bake()
        if obj.data:
            obj.data.calc_loop_triangles()
            verts.extend(part.p)
            tris+=len(obj.data.loop_triangles)
    root.obj['cockpitEye']=list(EYE)
    root.obj['cockpitPitchDeg']=PITCH
    root.obj['cockpitFovDeg']=FOV_Y
    root.obj['ratingMetres']=11000
    parts['CockpitEye'].obj['pitchDeg']=PITCH
    parts['CockpitEye'].obj['fovYDeg']=FOV_Y
    a=np.array(verts)
    print('K9 MODEL',tris,'tris',len(verts),'vertices',
          'min',a.min(axis=0),'max',a.max(axis=0),flush=True)
    assert np.isfinite(a).all()
    bpy.context.view_layer.update()
    return tris

def export_model(tris):
    OUT.parent.mkdir(parents=True,exist_ok=True)
    result=bpy.ops.export_scene.gltf(filepath=str(OUT),check_existing=False,export_format='GLB',
                export_draco_mesh_compression_enable=True,export_draco_mesh_compression_level=6,
                export_draco_position_quantization=14,export_draco_normal_quantization=12,
                export_draco_texcoord_quantization=14,export_draco_color_quantization=8,
                export_yup=True,export_animations=False,export_lights=False,export_cameras=False,
                export_texcoords=True,export_normals=True,export_apply=True,export_extras=True,
                export_image_format='AUTO')
    assert result=={'FINISHED'},result
    data=OUT.read_bytes()
    size=struct.unpack_from('<I',data,12)[0]
    doc=json.loads(data[20:20+size])
    prims=[p for me in doc['meshes'] for p in me['primitives']]
    count=sum(doc['accessors'][p['indices']]['count']//3 for p in prims)
    mats={m['name']:m for m in doc['materials']}
    # Alpha-test transfer films so that in Three they write depth like paint,
    # without a second blended surface competing with the transparent dome.
    film=mats['Mat_TransferStencils']
    film.update(alphaMode='MASK',alphaCutoff=.46)
    dome=mats['Mat_AcrylicDome']
    assert dome.get('alphaMode')=='BLEND' and not dome.get('doubleSided')
    assert len(doc['images'])==4,doc['images']
    assert 'metallicRoughnessTexture' in mats['Mat_EngineeringFinishes']['pbrMetallicRoughness']
    assert all(i['mimeType']=='image/png' and 'bufferView' in i for i in doc['images'])
    assert all('KHR_draco_mesh_compression' in p.get('extensions',{}) for p in prims)
    nodes={o['name']:o for o in doc['nodes']}
    assert not set(parts).difference(nodes)
    for name,part in parts.items():
        if part.parent:
            assert name in {doc['nodes'][i]['name'] for i in nodes[part.parent]['children']}
        assert 'rotation' not in nodes[name] and 'scale' not in nodes[name]
    for key,tag in [('HullShell','paint'),('HullFrame','frame'),('AcrylicDome','glass'),
              ('Light_FloodMain','flood'),('Light_NavPort','port'),('Light_NavStbd','stbd'),
              ('Light_Strobe','strobe')]:
        entries=doc['meshes'][nodes[key]['mesh']]['primitives']
        assert len(entries)==1 and doc['materials'][entries[0]['material']]['name']==MATS[tag].name
    assert not any('uri' in i for i in doc['images']+doc['buffers'])
    assert 45000<=count<=75000 and count==tris
    raw=json.dumps(doc,separators=(',',':'),ensure_ascii=False).encode('utf8')
    raw+=b' '*(-len(raw)%4)
    binary=data[20+size:]
    final=struct.pack('<4sIII4s',b'glTF',2,20+len(raw)+len(binary),len(raw),b'JSON')+raw+binary
    assert len(final)<3_500_000
    OUT.write_bytes(final)
    print('K9 DRACO',len(final),'bytes,',count,'triangles,',len(prims),'primitives,',
          len(nodes),'nodes,',len(mats),'materials',flush=True)

total_tris=check_build()
if not args.no_export: export_model(total_tris)


# --------------------------------------------------------------------------
# Render-only photographic setup. Created after export, never part of the GLB.
# --------------------------------------------------------------------------
def dome_optics():
    graph=MATS['glass'].node_tree
    nodes=graph.nodes
    link=graph.links.new
    bs=nodes.get('Principled BSDF')
    bs.inputs['Base Color'].default_value=(*lin('57839C'),1)
    bs.inputs['Alpha'].default_value=1
    bs.inputs['Metallic'].default_value=.64
    bs.inputs['Roughness'].default_value=.085
    bs.inputs['Coat Weight'].default_value=.32
    fres=nodes.new('ShaderNodeFresnel')
    fres.inputs[0].default_value=1.49
    boost=nodes.new('ShaderNodeMath')
    boost.operation='MULTIPLY_ADD'
    boost.inputs[1].default_value=1.59
    boost.inputs[2].default_value=.075
    boost.use_clamp=True
    link(fres.outputs[0],boost.inputs[0])
    geo=nodes.new('ShaderNodeNewGeometry')
    facing=nodes.new('ShaderNodeMath')
    facing.operation='SUBTRACT'
    facing.inputs[0].default_value=1
    link(geo.outputs['Backfacing'],facing.inputs[1])
    mask=nodes.new('ShaderNodeMath')
    mask.operation='MULTIPLY'
    link(facing.outputs[0],mask.inputs[0])
    link(boost.outputs[0],mask.inputs[1])
    trans=nodes.new('ShaderNodeBsdfTransparent')
    trans.inputs[0].default_value=(.955,.989,1,1)
    mix=nodes.new('ShaderNodeMixShader')
    link(mask.outputs[0],mix.inputs[0])
    link(trans.outputs[0],mix.inputs[1])
    link(bs.outputs[0],mix.inputs[2])
    link(mix.outputs[0],nodes.get('Material Output').inputs['Surface'])


def studio_microfinish():
    # Submillimetre orange peel and very fine blasted titanium at inspection
    # distance. Avoid a high-frequency normal map on the mobile game asset.
    for key,scale,strength,distance in (('paint',118,.084,.00072),
                  ('hardware',174,.058,.00039),('frame',155,.071,.0005)):
        graph=MATS[key].node_tree
        bs=graph.nodes.get('Principled BSDF')
        tc=graph.nodes.new('ShaderNodeTexCoord')
        tex=graph.nodes.new('ShaderNodeTexNoise')
        tex.inputs['Scale'].default_value=scale
        tex.inputs['Detail'].default_value=1.68
        tex.inputs['Roughness'].default_value=.531
        bump=graph.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value=strength
        bump.inputs['Distance'].default_value=distance
        graph.links.new(tc.outputs['Object'],tex.inputs['Vector'])
        graph.links.new(tex.outputs['Fac'],bump.inputs['Height'])
        graph.links.new(bump.outputs['Normal'],bs.inputs['Normal'])

def render_setup():
    scene.render.engine='CYCLES'
    c=scene.cycles
    c.device='CPU'
    c.samples=5 if args.draft else 44
    c.seed=9109
    c.use_adaptive_sampling=False
    c.use_denoising=True
    c.denoiser='OPENIMAGEDENOISE'
    c.denoising_use_gpu=False
    c.denoising_input_passes='RGB_ALBEDO_NORMAL'
    c.denoising_prefilter='ACCURATE'
    c.max_bounces=5
    c.diffuse_bounces=2
    c.glossy_bounces=3
    c.transparent_max_bounces=10
    c.transmission_bounces=3
    c.caustics_reflective=False
    c.caustics_refractive=False
    c.sample_clamp_indirect=4.5
    c.blur_glossy=.55
    c.filter_width=1.22
    scene.render.resolution_x=1280
    scene.render.resolution_y=720
    scene.render.resolution_percentage=60 if args.draft else 100
    scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGB'
    scene.render.image_settings.color_depth='8'
    scene.render.image_settings.compression=22
    scene.view_settings.view_transform='AgX'
    scene.view_settings.look='AgX - Medium High Contrast'
    scene.view_settings.exposure=-.23
    scene.world=bpy.data.worlds.new('Abyss studio')
    scene.world.use_nodes=True
    sky=scene.world.node_tree.nodes.get('Background')
    sky.inputs[0].default_value=(.085,.157,.241,1)
    sky.inputs[1].default_value=.424
    scene.use_nodes=True
    tree=scene.node_tree
    tree.nodes.clear()
    image=tree.nodes.new('CompositorNodeRLayers')
    glow=tree.nodes.new('CompositorNodeGlare')
    glow.glare_type='FOG_GLOW'
    glow.quality='HIGH'
    glow.inputs['Threshold'].default_value=2.6
    glow.inputs['Strength'].default_value=.235
    glow.inputs['Size'].default_value=.51
    output=tree.nodes.new('CompositorNodeComposite')
    tree.links.new(image.outputs['Image'],glow.inputs['Image'])
    tree.links.new(glow.outputs['Image'],output.inputs['Image'])
    dome_optics()
    studio_microfinish()

def add_obj(name,data):
    obj=bpy.data.objects.new(name,data)
    scene.collection.objects.link(obj)
    return obj

def set_camera(view):
    eye,target=(Vector(v) for v in {
        'front34':((5.98,2.871,7.891),(0,.034,.159)),
        'rear34':((-5.24,2.246,-8.365),(0,.023,-.207)),
        'profile':((9,.042,.029),(0,.042,.029)),
        'closeup':((-2.143,.565,4.922),(-.274,.153,1.39)),
        'cockpit':(EYE,EYE+Y*sin(radians(PITCH))+Z*cos(radians(PITCH)))
    }[view])
    cam=bpy.data.cameras.new('Inspection optics '+view)
    obj=add_obj('Camera '+view,cam)
    obj.location=B(eye)
    obj.rotation_euler=(B(target-eye)).to_track_quat('-Z','Y').to_euler()
    cam.clip_start=.025
    cam.clip_end=170
    cam.sensor_fit='HORIZONTAL'
    cam.sensor_width=36
    if view=='profile':
        cam.type='ORTHO'
        cam.ortho_scale=6.036
    elif view=='cockpit':
        cam.lens=18/(math.tan(radians(FOV_Y)*.5)*16/9)
    elif view=='closeup':
        cam.lens=35.1
    else:
        # Fill the frame with a consistent safe zone without keystoning.
        f=nrm(target-eye)
        u=f.cross(Y).normalized()
        v=u.cross(f)
        pos=np.array([p for part in parts.values() for p in part.p])-np.array(eye)
        uv=pos@np.stack([u,v],axis=1)/(pos@np.array(f))[:,None]
        x,y=(np.max(uv,axis=0)+np.min(uv,axis=0))*.5
        ww,hh=np.ptp(uv,axis=0)
        width=max(ww/.88,hh*16/9/.862)
        cam.lens=cam.sensor_width/width
        cam.shift_x=x/width
        cam.shift_y=y/width-.003
    scene.camera=obj
    return obj

def softbox(name,loc,target,power,color,width,height=None):
    lamp=bpy.data.lights.new(name,'AREA')
    lamp.shape='RECTANGLE' if height else 'DISK'
    lamp.size=width
    if height: lamp.size_y=height
    lamp.energy=power
    lamp.color=lin(color)
    o=add_obj(name,lamp)
    o.location=B(loc)
    o.rotation_euler=(B(target)-B(loc)).to_track_quat('-Z','Y').to_euler()
    return o

def studio_surface(name,rows,mat,uv=False):
    p=Part('Studio '+name,parent=None)
    p.grid(rows,mat,rect=(0,0,1,1) if uv else None)
    o=p.bake()
    del parts[p.name]
    return o

def cove(view):
    cam=scene.camera
    floor=material('floor'+view,'Midnight enamel '+view,'142637',.17,.551,.036)
    # Soft sweep into the backdrop beyond the runner footprint. The inner
    # enamel still catches real shadows and reflections from the vehicle.
    g=floor.node_tree
    n=g.nodes
    link=g.links.new
    bs=n.get('Principled BSDF')
    bs.inputs['Specular IOR Level'].default_value=.19
    coords=n.new('ShaderNodeTexCoord')
    dist=n.new('ShaderNodeVectorMath')
    dist.operation='DISTANCE'
    link(coords.outputs['Window'],dist.inputs[0])
    dist.inputs[1].default_value=(.497,.404,0)
    falloff=n.new('ShaderNodeMapRange')
    falloff.inputs['From Min'].default_value=.085
    falloff.inputs['From Max'].default_value=.773
    falloff.interpolation_type='SMOOTHERSTEP'
    link(dist.outputs['Value'],falloff.inputs['Value'])
    mix=n.new('ShaderNodeMixRGB')
    mix.inputs[1].default_value=(.037,.151,.221,1)
    mix.inputs[2].default_value=(.0018,.0048,.014,1)
    link(falloff.outputs['Result'],mix.inputs[0])
    emission=n.new('ShaderNodeEmission')
    link(mix.outputs['Color'],emission.inputs['Color'])
    geo=n.new('ShaderNodeNewGeometry')
    radius=n.new('ShaderNodeVectorMath')
    radius.operation='LENGTH'
    link(geo.outputs['Position'],radius.inputs[0])
    mask=n.new('ShaderNodeMapRange')
    mask.inputs['From Min'].default_value=2.45
    mask.inputs['From Max'].default_value=4.34
    mask.interpolation_type='SMOOTHERSTEP'
    link(radius.outputs['Value'],mask.inputs['Value'])
    composite=n.new('ShaderNodeMixShader')
    link(mask.outputs['Result'],composite.inputs[0])
    link(bs.outputs[0],composite.inputs[1])
    link(emission.outputs[0],composite.inputs[2])
    link(composite.outputs[0],n.get('Material Output').inputs['Surface'])
    f=nrm((cam.location[0],0,-cam.location[1]))
    u=Y.cross(f)
    profile=[(12,-1.164),(-3.41,-1.164)]
    for a in seq(0,pi*.5,24)[1:]:
        profile.append((-3.41-3.4*sin(a),2.236-3.4*cos(a)))
    profile.append((-6.81,15))
    if view=='profile': profile=[(-6.81,-12),(-6.81,12)]
    rows=[[f*s+Y*h+x*u for x in (-22,22)] for s,h in profile]
    o=studio_surface(view,rows,'floor'+view)
    return o,f

def abyss_plate():
    # In-camera backdrop for the pilot inspection. A repeatable floating
    # point seascape with distant basalt ridges, crepuscular rays and snow.
    rng=np.random.default_rng(91501)
    w,h=1600,900
    xx=np.linspace(-1,1,w,dtype=np.float32)[None,:]
    yy=np.linspace(0,1,h,dtype=np.float32)[:,None]
    lum=np.exp(-3.73*yy-1.37*(xx+.12)**2)
    angular=(xx+.327)/(yy+1.03)
    shaft=np.zeros((h,w),dtype=np.float32)
    for i in range(43):
        center=rng.uniform(-.813,.64)
        sigma=rng.uniform(.002,.038)
        shaft+=rng.uniform(.009,.172)*np.exp(-((angular-center)/sigma)**2)
    sea=np.zeros((h,w,4),dtype=np.float32)
    sea[:,:,3]=1
    def rgb(v):
        return np.array(v,dtype=np.float32)[None,None,:]
    light=lum*(.65+shaft)
    sea[:,:,:3]=rgb((.0015,.009,.033))+light[:,:,None]*rgb((.028,.296,.47))
    for i in range(6):
        side=1 if i%2==0 else -1
        x=xx*side
        y0=.58+.08*i-.57*x+.006*np.cos(14*x+3*i)+.028*np.sin(21*x+i)
        for k in range(6):
            count=10*(2**k)
            noise=np.interp(np.linspace(0,1,w),np.linspace(0,1,count),rng.uniform(-1,1,count))
            y0+=.052*(.67**k)*noise
        silhouette=np.clip((yy-y0)*160,0,1)
        shade=.68-.064*i
        depth=np.maximum(yy-y0,0)
        crags=1+.174*np.cos(x*87+i+3*yy)+.11*np.sin(x*337+5*yy)
        stone=(lum*.22+.11*np.exp(-13*depth)*crags)*shade
        dark=rgb((.002,.009,.019))*(1-i*.14)+stone[:,:,None]*rgb((.014,.111,.207))
        sea[:,:,:3]=sea[:,:,:3]*(1-silhouette[:,:,None])+dark*silhouette[:,:,None]
    for i in range(1154):
        x=rng.integers(8,w-8)
        y=rng.integers(8,h-8)
        r=rng.uniform(.25,1.1) if i%13 else rng.uniform(1.3,3.7)
        z=np.arange(-6,7)**2
        spot=np.exp(-(z[:,None]+z[None,:])/(r*r))
        power=.4*rng.uniform(.07,1.2)/max(.91,r)
        sea[y-6:y+7,x-6:x+7,:3]+=spot[:,:,None]*rgb((.4,.8,1))*power
    image=bpy.data.images.new('Hadal ridges',width=w,height=h,float_buffer=True)
    image.colorspace_settings.name='Non-Color'
    image.pixels.foreach_set(sea[::-1].ravel())
    image.update()
    mat=material('abyss','Abyss lightfield','010C26')
    t=mat.node_tree
    tex=t.nodes.new('ShaderNodeTexImage')
    tex.image=image
    emission=t.nodes.new('ShaderNodeEmission')
    emission.inputs['Strength'].default_value=1.68
    t.links.new(tex.outputs['Color'],emission.inputs['Color'])
    t.links.new(emission.outputs[0],t.nodes.get('Material Output').inputs['Surface'])
    f=Y*sin(radians(PITCH))+Z*cos(radians(PITCH))
    p=EYE+f*12
    v=nrm((-X).cross(f))*12*math.tan(radians(FOV_Y)*.5)*1.025
    u=-X*v.length*16/9
    o=studio_surface('Trench',[[p-u-v,p+u-v],[p-u+v,p+u+v]],'abyss',True)
    o.visible_shadow=False
    o.visible_diffuse=False
    o.visible_glossy=False
    return o

def lighting(view):
    interior=view=='cockpit'
    k=.23 if interior else 1
    result=[]
    def light(*a):
        result.append(softbox(*a))
    if not interior:
        floor,d=cove(view)
        result.append(floor)
    else:
        result.append(abyss_plate())
    light('North softbox',(2.65,5.22,2.33),(0,.32,-.075),497*k,'FFF2DD',5.68,2.84)
    light('Cool edge',(-3.24,2.66,-2.554),(0,0,0),581*k,'9CDFFF',5.12,1.37)
    light('Stern strip',((-.437,4.02,-3.766) if view=='front34' else (2.096,1.249,-4.096)),(.218,.09,-.954),451*k,'AEDBFF',3.59,1.36)
    light('Port strip',(4.614,1.03,.091),(.387,0,.635),341*k,'7BBCE0',1.61,4.11)
    light('Starboard fill',(-4.02,1.73,1.363),(-.778,.256,.302),325*k,'CEE5FF',3.45,2.94)
    light('Bow reflection',(-.852,3.105,4.704),(0,.093,1.673),275*k,'E4F3FF',3.777,.55)
    light('Aft reflectors',(-1.118,.478,-4.611),(.14,-.106,-1.877),(180 if view=='rear34' else 34)*k,'FFEBCA',2.329,1.113)
    if view=='front34':
        light('Nozzle bounce',(1.582,.224,3.565),(1.17,.0,.597),69,'FFE0A3',1.462,.4)
    light('Lower bounce',(.05,-.91,3.882),(0,-.384,.189),72*k,'7ABFFF',3.15,1.51)
    light('Helm cyan',(.228,.461,1.058),(0,-.226,.617),3.9 if interior else 7.1,'52D6FF',.34,.132)
    light('Overhead fill',(0,.179,.904),(0,.79,1.351),2.2 if interior else 1.1,'BCCFDB',.391,.125)
    light('Helm practical',(-.503,.108,1.21),(.18,.206,.157),2.25 if interior else 5.47,'FFA554',.128,.31)
    if interior:
        light('Console bounce',(-.29,.294,.623),(.268,-.079,1.122),3.6,'ACDCFF',.482,.291)
        light('Remote arms',(.005,.281,2.776),(0,-.5,2.1),45,'63D7FF',1.51,.461)
    return result

def render(view):
    camera=set_camera(view)
    stage=lighting(view)
    scene.render.filepath=str(RENDERS/('sub_'+view+'.png'))
    scene.render.threads_mode='FIXED'
    scene.render.threads=6
    print('K9 waiting for exclusive Cycles slot:',view,flush=True)
    with LOCK.open('a+b') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        try:
            print('K9 rendering',view,'on 6 CPU threads',flush=True)
            result=bpy.ops.render.render(write_still=True)
        finally:
            fcntl.flock(lock,fcntl.LOCK_UN)
    assert result=={'FINISHED'}
    with open(scene.render.filepath,'rb') as png:
        header=png.read(24)
    assert header.startswith(b'\x89PNG\r\n\x1a\n')
    assert struct.unpack_from('>II',header,16)==((768,432) if args.draft else (1280,720))
    for obj in stage+[camera]:
        bpy.data.objects.remove(obj,do_unlink=True)
    print('K9 finished',view,flush=True)

if not args.glb_only:
    RENDERS.mkdir(parents=True,exist_ok=True)
    render_setup()
    for view in args.views: render(view)

