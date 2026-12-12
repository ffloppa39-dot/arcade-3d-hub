"""AUTOBAHN APEX | X290, modelled in metres. Blender 4.5 LTS, no asset dependencies.

Run with Blender --background --python-exit-code 1 --python blender/build_mercedes.py
The body is a network of Hermite sections. All coordinates are in vehicle space,
except the four wheel assemblies, steering wheel and aerofoil, which use local pivots.
"""
import bpy
import numpy as np
import math
import json
import struct
import sys
from collections import Counter
from pathlib import Path
from functools import lru_cache
from math import sin, cos, sqrt, pi, exp, atan2, hypot, radians
from mathutils import Vector as V

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'public/assets/models/mercedes_amg_gt63s.glb'
TAU = 2*pi
X, Y, Z = V((1,0,0)), V((0,1,0)), V((0,0,1))
O = V((0,0,0))
AXLES = {'FL':(.84,-1.475,.355), 'FR':(-.84,-1.475,.355),
         'RL':(.855,1.475,.355), 'RR':(-.855,1.475,.355)}
HINGE = (0,2.110,.997)
STEERING = 'SteeringWheel'
HUB = (.397,-.410,.844)
RAKE = radians(21)
PAINT, BLACK, CHROME = 'BodyShell', 'BodyTrim_Black', 'BodyTrim_Chrome'
CAB, WIN, FRONT, BACK = 'Interior','Glass_Windows','Glass_HeadlightLens','Glass_TaillightLens'
AERO = 'ActiveSpoiler'
DRL, BEAM, TAIL, STOP, REV = 'Light_DRL','Light_Headlight','Light_Taillight','Light_Brake','Light_Reverse'
LEFT, RIGHT = 'Light_Blinker_L','Light_Blinker_R'
FIXED = (PAINT,BLACK,CHROME,CAB,WIN,FRONT,BACK,AERO,STEERING,DRL,BEAM,TAIL,STOP,REV,LEFT,RIGHT)
MATS, PARTS, NODES = {}, {}, {}
DEFAULTS = {PAINT:'paint',BLACK:'piano',CHROME:'chrome',WIN:'window',FRONT:'lens',BACK:'ruby',
            CAB:'leather',STEERING:'leather',AERO:'paint',DRL:'drl',BEAM:'main',TAIL:'tail',STOP:'brake',
            REV:'reverse',LEFT:'left',RIGHT:'right'}

def rgb(hexcode):
    def linear(x):
        return x/12.92 if x <= .04045 else ((x+.055)/1.055)**2.4
    return tuple(linear(x/255) for x in bytes.fromhex(hexcode))

def material(key, name, color, metal=0, rough=.32, coat=0, alpha=1, light=None, energy=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = False
    m = mat.node_tree.nodes.get('Principled BSDF')
    tint = (*rgb(color),1)
    mat.diffuse_color = (*tint[:3],alpha)
    mat.metallic, mat.roughness = metal, rough
    settings = {'Base Color':tint,'Metallic':metal,'Roughness':rough,'IOR':1.5,
                'Coat Weight':coat,'Coat Roughness':.105,'Specular IOR Level':.5,'Alpha':alpha}
    if light:
        settings.update({'Emission Color':(*rgb(light),1),'Emission Strength':energy})
    for k,v in settings.items():
        m.inputs[k].default_value = v
    if alpha<1:
        mat.surface_render_method='BLENDED'
        mat.use_transparency_overlap=False
    MATS[key]=mat

def palette():
    # Colour channels are specified as automotive sRGB swatches.
    material('paint','Mat_BodyPaint','325B85',.68,.288,.73)
    material('chrome','Mat_Chrome','E1E7F1',.97,.175,.3)
    material('alloy','Mat_SatinAluminium','9AA4AE',.87,.29,.14)
    material('piano','Mat_Obsidian','11151B',.43,.21,.55)
    material('carbon','Mat_Graphite','262A30',.52,.345,.2)
    material('void','Mat_Recess','06080B',.08,.62)
    material('seal','Mat_Gasket','111418',.04,.52)
    material('tyre','Mat_Tyre','202328',.035,.54)
    material('rim','Mat_Rim','626A76',.86,.25,.65)
    material('cut','Mat_DiamondCut','D2DAE3',.93,.205,.4)
    material('rotor','Mat_Rotor','949297',.81,.36)
    material('red','Mat_Caliper','E00D17',.28,.26,.6)
    material('window','Mat_Glass','182C3B',.18,.13,.24,.45)
    material('roof','Mat_Panorama','172430',.37,.145,.65,.86)
    material('lens','Mat_OpticalGlass','52718C',.29,.085,.40,.14)
    material('ruby','Mat_RubyLens','8F0411',.22,.145,.72,.29)
    material('oxblood','Mat_RedReflector','790813',.43,.245,.7)
    material('iris','Mat_Projector','314963',.56,.145,.4)
    material('drl','Mat_DRL_Emissive','E2F4FF',.12,.18,.3,1,'CFE7FF',5.5)
    material('main','Mat_Headlight_Emissive','D7ECFF',.36,.13,.4,1,'D7ECFF',1.7)
    material('tail','Mat_Taillight_Emissive','FD0210',.14,.2,.4,1,'FF030C',3.4)
    material('brake','Mat_Brake_Emissive','AB0711',.28,.2,.5,1,'FF0002',.12)
    material('reverse','Mat_Reverse_Emissive','B4C7D5',.6,.24,.35,1,'F4FAFF',.03)
    for side in 'LR':
        material('left' if side=='L' else 'right','Mat_Blinker'+side+'_Emissive',
                 'B7641A',.38,.255,.35,1,'FF7900',.025)
    material('leather','Mat_Nappa','21242C',.04,.5)
    material('cognac','Mat_SeatInlay','964934',.04,.51)
    material('stitch','Mat_Piping','D6AB91',.1,.45)
    material('screen','Mat_Widescreen','03060B',.05,.34,.035,1,'FFFFFF',2.0)
    material('accent','Mat_ContrastSeam','CD2636',.1,.34,.2)
    material('reflect','Mat_Mirror','7B8C9E',.94,.067,.16)
    material('ice','Mat_Ambient','8ADCFF',.23,.24,.1,1,'44BBFF',1.4)

def clamp(x,a=0,b=1):
    return min(b,max(a,x))

def mix(a,b,t):
    return a+(b-a)*t

def smooth(a,b,x):
    t=clamp((x-a)/(b-a))
    return t*t*(3-2*t)

def bell(x,center,width):
    return exp(-((x-center)/width)**2)

def space(a,b,n):
    return [mix(a,b,i/n) for i in range(n+1)]

def cycle(n,phase=0):
    return [TAU*i/n+phase for i in range(n)]

def signedpow(x,n):
    return math.copysign(abs(x)**n,x)

def curve(data):
    """Shape preserving cubic Hermite interpolation of measured section lines."""
    xs,ys=zip(*data)
    ds=[(b-a)/(v-u) for a,b,u,v in zip(ys,ys[1:],xs,xs[1:])]
    ms=[ds[0]]+[2*a*b/(a+b) if a*b>0 else 0 for a,b in zip(ds,ds[1:])]+[ds[-1]]
    def val(x):
        import bisect
        i=clamp(bisect.bisect_right(xs,x)-1,0,len(xs)-2)
        h=xs[i+1]-xs[i]
        t=clamp((x-xs[i])/h)
        return mix(ys[i],ys[i+1],t*t*(3-2*t))+h*t*(1-t)*(ms[i]*(1-t)-ms[i+1]*t)
    return val

def path(keys,n=3,loop=False):
    """Interpolating cardinal spline. Endpoints are included only once."""
    p=list(map(V,keys))
    out=[]
    for i in range(len(p) if loop else len(p)-1):
        a,b=p[i],p[(i+1)%len(p)]
        v=(b-p[i-1])*.5 if loop or i else b-a
        w=(p[(i+2)%len(p)]-a)*.5 if loop or i+2<len(p) else b-a
        for j in range(n):
            t=j/n
            out.append(a.lerp(b,t*t*(3-2*t))+t*(1-t)*((1-t)*v-t*w))
    if not loop:
        out.append(p[-1])
    return out

def ellipse(center,axis1,axis2,n=24,shape=1):
    return [V(center)+axis1*signedpow(cos(a),shape)+axis2*signedpow(sin(a),shape) for a in cycle(n)]

def plane_axes(normal):
    axis=V(normal).normalized()
    a=(Z if abs(axis.z)<.9 else Y).cross(axis).normalized()
    return a,axis.cross(a)

class Batch:
    """One indexed mesh per runtime node. Rings can have sharp or soft transitions."""
    def __init__(self,name):
        self.name=name
        self.vertices=[]
        self.faces=[]
        self.attrs=[]
        self.normals={}
        self.uv={}
        self.indices={}
    def add(self,points,normals=None):
        start=len(self.vertices)
        self.vertices.extend(map(tuple,points))
        if normals is not None:
            for i,n in enumerate(normals):
                if n is not None:
                    self.normals[start+i]=tuple(V(n).normalized())
        return list(range(start,len(self.vertices)))
    def face(self,ids,mat=None,soft=False):
        key=mat or DEFAULTS[self.name]
        self.faces.append(ids)
        self.attrs.append((self.indices.setdefault(key,len(self.indices)),soft))
    def create(self,parent,offset=O):
        if not self.faces:
            raise ValueError(f'Empty mesh: {self.name}')
        mesh=bpy.data.meshes.new(self.name+'Mesh')
        mesh.from_pydata(self.vertices,[],self.faces)
        for key in self.indices:
            mesh.materials.append(MATS[key])
        mesh.polygons.foreach_set('material_index',[a for a,_ in self.attrs])
        mesh.polygons.foreach_set('use_smooth',[s for _,s in self.attrs])
        mesh.update()
        if self.uv:
            uv=mesh.uv_layers.new(name='Display')
            for loop in mesh.loops:
                uv.data[loop.index].uv=self.uv.get(loop.vertex_index,(0.,0.))
        if self.normals:
            mesh.normals_split_custom_set_from_vertices([self.normals.get(i,(0,0,0)) for i in range(len(self.vertices))])
        obj=bpy.data.objects.new(self.name,mesh)
        bpy.context.scene.collection.objects.link(obj)
        obj.parent=parent
        obj.location=offset
        NODES[self.name]=obj
        return sum(len(f)-2 for f in self.faces)

def surface(name,rows,mat=None,*,closed=False,wrap=False,normal=None,flip=False,soft=True,normals=None,caps=False):
    """Rows along v, columns along u. Vertex winding is du x dv."""
    batch=PARTS[name]
    nv,nu=len(rows),len(rows[0])
    if normal is not None:
        i,j=(nv-1)//2,(nu-1)//2
        du=V(rows[i][j+1])-V(rows[i][j])
        dv=V(rows[i+1][j])-V(rows[i][j])
        flip=du.cross(dv).dot(normal)<0
    ids=[batch.add(row,normals[k] if normals else None) for k,row in enumerate(rows)]
    for i in range(nv-1+int(wrap)):
        a,b=ids[i],ids[(i+1)%nv]
        m=mat[i] if isinstance(mat,list) else mat
        for j in range(nu-1+int(closed)):
            k=(j+1)%nu
            f=(a[j],a[k],b[k],b[j])
            batch.face(f[::-1] if flip else f,m,soft)
    if caps:
        for i,d in [(0,True),(-1,False)]:
            m=mat[i] if isinstance(mat,list) else mat
            batch.face(ids[i][::-1] if d!=flip else ids[i],m,False)

def polygon(name,points,mat=None,normal=None,soft=False):
    points=list(map(V,points))
    if normal is not None:
        n=sum((a.cross(b) for a,b in zip(points,points[1:]+points[:1])),O.copy())
        if n.dot(normal)<0:
            points.reverse()
    batch=PARTS[name]
    batch.face(batch.add(points),mat,soft)

def pipe(name,points,radius,mat=None,n=6,loop=False,up=None,cap=False):
    """Sweep a small round or elliptical profile with a stable transported frame."""
    pts=list(map(V,points))
    rows=[]
    prev=V(up) if up is not None else None
    for i,p in enumerate(pts):
        a=pts[i-1] if i or loop else p
        b=pts[(i+1)%len(pts)] if loop or i+1<len(pts) else p
        t=(b-a).normalized()
        if prev is None or abs(prev.dot(t))>.999:
            prev=plane_axes(t)[0]
        h=(prev-t*prev.dot(t)).normalized()
        prev=h
        r=radius[i] if isinstance(radius,list) else radius
        rx,ry=r if isinstance(r,tuple) else (r,r)
        rows.append(ellipse(p,h*rx,t.cross(h)*ry,n))
    surface(name,rows,mat,closed=True,wrap=loop,caps=cap and not loop)

def barrel(name,center,axis,rings,mat=None,n=24,fill=False,shape=1,phase=0):
    """Turn axial offset / radius pairs about an axis."""
    a,b=plane_axes(axis)
    circles=[a*signedpow(cos(u),shape)+b*signedpow(sin(u),shape) for u in cycle(n,phase)]
    rows=[[V(center)+V(axis)*d+c*r for c in circles] for d,r in rings]
    surface(name,rows,mat,closed=True,caps=fill)

def disc(name,p,axis,r,mat=None,n=16):
    u,v=plane_axes(axis)
    polygon(name,ellipse(p,u*r,v*r,n),mat)

def pad(name,center,axes,mat=None,n=12,shape=.48,soft=True):
    """A softly bevelled cushion or moulding, defined by three half-axes."""
    a,b,c=map(V,axes)
    rows=[ellipse(V(center)+c*h,a*w,b*w,n,shape) for h,w in [(-1,.78),(-.76,.975),(.05,1),(.78,.97),(1,.785)]]
    surface(name,rows,mat,closed=True,caps=True,soft=soft,flip=a.cross(b).dot(c)<0)

def block(name,center,axes,mat=None):
    a,b,c=map(V,axes)
    rows=[[V(center)+a*i+b*j+c*k for i,j in [(-1,-1),(1,-1),(1,1),(-1,1)]] for k in (-1,1)]
    surface(name,rows,mat,closed=True,soft=False,caps=True,flip=a.cross(b).dot(c)<0)

def empty(name,parent=None,location=O):
    node=bpy.data.objects.new(name,None)
    bpy.context.scene.collection.objects.link(node)
    node.parent=parent
    node.location=location
    NODES[name]=node
    return node

# The half-perimeter s follows the car from the front centre, round the wheel
# arches on the left or right, to the centre of the tail. q measures each end
# from the centre line. Axial sections on both caps roll under at their edges.
EDGE, ARC, END=1.96,1.2,3.16
SILL=.144
RARCH=.381
width=curve([(-1.96,.946),(-1.7,.951),(-1.46,.954),(-1.18,.952),(-.94,.94),
             (-.5,.93),(.18,.923),(.62,.929),(.96,.948),(1.3,.956),(1.5,.958),
             (1.75,.957),(1.96,.95)])
height=curve([(-1.96,.777),(-1.71,.814),(-1.49,.836),(-1.2,.856),(-.925,.868),(-.65,.878),
              (-.15,.891),(.55,.904),(.935,.915),(1.3,.934),(1.55,.937),(1.74,.923),(1.96,.895)])
front_x=curve([(0,0),(.3,.299),(.5,.495),(.63,.62),(.76,.739),(.88,.837),
               (.97,.89),(1.055,.922),(1.14,.94),(1.2,.946)])
front_y=curve([(0,2.494),(.25,2.488),(.48,2.463),(.64,2.415),(.77,2.351),
               (.88,2.268),(.97,2.18),(1.07,2.081),(1.2,1.96)])
front_z=curve([(0,.714),(.35,.718),(.555,.728),(.735,.744),(.935,.762),(1.2,.777)])
rear_x=curve([(0,0),(.26,.26),(.5,.497),(.7,.688),(.84,.811),(.94,.878),
              (1.02,.918),(1.116,.942),(1.2,.950)])
rear_y=curve([(0,2.518),(.24,2.512),(.5,2.476),(.69,2.426),(.835,2.357),
              (.935,2.277),(1.037,2.163),(1.2,1.96)])
rear_z=curve([(0,.913),(.42,.908),(.69,.893),(.895,.873),(1.05,.881),(1.2,.895)])
front_roll=curve([(.14,-.043),(.19,-.04),(.265,-.045),(.345,-.02),(.384,.003),
                  (.42,.006),(.46,.002),(.51,-.002),(.58,-.013),(.65,-.034),
                  (.69,-.052),(.73,-.09),(.81,-.16)])
rear_roll=curve([(.14,-.164),(.215,-.109),(.30,-.048),(.37,-.019),(.445,-.001),(.53,.007),
                 (.58,.003),(.645,-.011),(.71,-.042),(.785,-.083),(.862,-.131),(.94,-.186)])
upper_roll=curve([(0,-.054),(.011,-.037),(.03,-.022),(.064,-.009),(.098,-.003),
                  (.146,0),(.206,-.001),(.295,-.005),(.42,-.012),(.60,-.024),(.8,-.038)])
lower_roll=curve([(.115,-.051),(.154,-.039),(.191,-.026),(.21,-.026),(.225,-.029),
                  (.252,-.024),(.302,-.016),(.46,-.003),(.59,0),(.99,0)])
bumper_roll=curve([(.115,-.051),(.154,-.039),(.212,-.028),(.302,-.016),
                   (.46,-.003),(.59,0),(.99,0)])

def station(end,q):
    return end*(END-q)

def shoulder(s):
    if -EDGE<=s<=EDGE:
        return height(s)
    return (front_z if s<0 else rear_z)(END-abs(s))

def skin(side,s,z):
    """Master surface of both painted sides and front/rear bumper covers."""
    y=clamp(s,-EDGE,EDGE)
    w=width(y)
    q=END-abs(s)
    x=w
    turn=1
    if s < -EDGE or s > EDGE:
        front=s<0
        turn=smooth(.54,1.2,q)
        x=(front_x if front else rear_x)(q)
        roll=(front_roll if front else rear_roll)(z)
        y=(-1 if front else 1)*((front_y if front else rear_y)(q)+roll*(1-smooth(.77,1.2,q)))
    # The highlight changes direction below the shoulder and above the rocker.
    if s>EDGE:
        pocket=(1-smooth(.275,.425,q))*smooth(.319,.399,z)*(1-smooth(.556,.648,z))
        y-=.071*pocket
    # The rocker rebate stops at the wheel well. Extending it into the
    # bumper produces a short square highlight at the bottom of the arch.
    inset=upper_roll(shoulder(s)-z)+mix(lower_roll(z),bumper_roll(z),smooth(1.36,1.78,abs(s)))
    band=smooth(-1.25,-.90,s)*(1-smooth(.78,1.36,s))
    line=.32+.036*s
    inset+=band*(.009*bell(z,line,.029)-.011*bell(z,line+.082,.076)-.012*bell(z,.239,.041))
    d=abs(s)-1.475
    fender=hypot(d,max(z-.355,0))
    inset+=.0052*bell(fender,.402,.084)+.0032*bell(d,0,.46)*bell(z,.72,.108)
    if s>0:
        inset+=.0038*bell(s,1.31,.465)*bell(z,.825,.068)
    # Radius the four feet of each side panel into the rocker and bumper returns.
    # The lip and skirt use this same map, so their tips follow the rolled edge.
    foot=bell(abs(d),RARCH,.048)*(1-smooth(.134,.263,z))
    y+=math.copysign(.021*foot,s*d)
    z+=.034*foot
    return V((side*(x+inset*turn),y,z))

def outward(side,s,z):
    ds=skin(side,s+.00035,z)-skin(side,s-.00035,z)
    dz=skin(side,s,z+.00035)-skin(side,s,z-.00035)
    return ds.cross(dz).normalized()*side

def facepoint(end,q,z,lift=0):
    side=1 if q>=0 else -1
    s=station(end,abs(q))
    p=skin(side,s,z)
    # Centred detail has a smooth symmetric normal even on the join.
    if lift:
        normal=outward(side,s,z)
        normal.x*=smooth(0,.05,abs(q))
        p+=normal.normalized()*lift
    return p

def flank(side,y,z,lift=0):
    return skin(side,y,z)+X*(side*lift)

def lip_station(axle,a,r=RARCH):
    if a<0:
        return axle+r,.355+a
    if a>pi:
        return axle-r,.355-(a-pi)
    return axle+r*cos(a),.355+r*sin(a)

def arch_limits(s):
    d=abs(abs(s)-1.475)
    if d<=RARCH+1e-7:
        return .355+sqrt(max(0,RARCH*RARCH-d*d))
    return SILL

def flanks(side):
    cap_samples=space(0,.58,8)+space(.62,.94,8)+[.987,1.03,1.08,1.138,1.2]
    stations=[station(-1,q) for q in cap_samples]+[-1.925,-1.888,-1.864]
    for axle in (-1.475,1.475):
        stations.extend([axle-RARCH-.001]+[axle+RARCH*cos(a) for a in space(pi,0,28)]+[axle+RARCH+.001])
        if axle<0:
            stations+=space(-1.071,1.071,20)
    stations+=[1.864,1.888,1.925]+[station(1,q) for q in reversed(cap_samples)]
    # Adaptive row spacing keeps a rounded silhouette even above the tyres.
    def column(s):
        lo=arch_limits(s)
        hi=shoulder(s)
        zn=[SILL,.187,.219,.255,.30,.345,.413,.49,.57,.65,.72]
        if abs(s)>1.94:
            zn=[SILL,.19,.24,.309,.37,.405,.46,.53,.608,.669,.725]
        zs=[z for z in zn if z<hi-.136]
        zs+=[hi-k for k in (.122,.081,.052,.028,.011,0)]
        return [lo+(hi-lo)*(z-SILL)/(hi-SILL) for z in zs]
    # Each vertical strip is triangulated as a zipper to preserve the same
    # curvature field where the number of transverse sections changes.
    batch=PARTS[PAINT]
    prev=None
    for s in stations:
        zs=column(s)
        ids=batch.add([skin(side,s,z) for z in zs],[outward(side,s,z) for z in zs])
        if prev:
            last,az,aid=prev
            i=j=0
            while i<len(az)-1 or j<len(zs)-1:
                if i+1<len(az) and (j+1==len(zs) or az[i+1]<zs[j+1]):
                    f=(aid[i],ids[j],aid[i+1])
                    i+=1
                else:
                    f=(aid[i],ids[j],ids[j+1])
                    j+=1
                batch.face(f if side==1 else f[::-1],'paint',True)
        prev=s,zs,ids
    for axle in (-1.475,1.475):
        # Return of the metal skin into a complete black wheel tub and backplate.
        angles=[-.211,-.176,-.116]+space(0,pi,28)+[pi+.116,pi+.176,pi+.211]
        rows=[]
        for rad,dx in [(RARCH+.039,-.003),(RARCH+.028,.0045),(RARCH+.010,.008678),
                       (RARCH+.001,.00867),(RARCH-.002,.005),(RARCH-.002,-.015)]:
            rows.append([flank(side,*lip_station(axle,a,rad),dx) for a in angles])
        surface(PAINT,rows,normal=side*X)
        inner=[V((side*.625,p.y,p.z)) for p in rows[-1]]
        surface(BLACK,[rows[-1],inner],'seal',normal=-Z)
        polygon(BLACK,inner,'void',side*X)
        # Shadow lip, also hides the inside edge when looking along the rocker.
        surface(BLACK,[rows[-1],[p-X*side*.012-Z*.004 for p in rows[-1]]],'void',normal=-Z)
    # Concave sill, folded return and a graphite shoe.
    span=[-1.095,-1.076,-1.04]+space(-.972,.972,16)+[1.04,1.076,1.095]
    def sill(y,i):
        flare=(abs(y)/1.095)**3
        z,dx=[(.243+.046*flare,-.005),(.201+.049*flare,.011),(.176+.022*flare,.037),
              (.159+.017*flare,.044),(.142+.011*flare,.042),(.124,.032),(.124,-.07)][i]
        return flank(side,y,z,dx)
    surface(PAINT,[[sill(y,i) for y in span] for i in range(5)],normal=X*side)
    surface(BLACK,[[sill(y,i) for y in span] for i in (4,5,6)],'piano',normal=X*side)
    pipe(CHROME,[sill(y,3)+X*side*.001 for y in span],.003,'alloy',4)
    # Front and rear trays bridge the bumper to the closed, flat central floor.
    for e in (-1,1):
        rim=[skin(side,s,SILL) for s in stations if e*s>1.8561]
        # A soft kick-up at the wheel opening conceals the tray's outer edge.
        inner=[V((0,p.y,p.z)) for p in rim]
        surface(BLACK,[rim,inner],'seal',normal=-Z)

def underbody():
    # Taper the floor ahead of each tyre. A full-depth slab would show in profile.
    half=[(0,.122,.859),(.88,.124,.86),(.995,.129,.855),(1.047,.146,.83),
          (1.074,.165,.77),(1.108,.19,.636),(1.25,.204,.633),(1.77,.204,.633),
          (1.87,.184,.64),(1.922,.161,.654),(1.98,.147,.689),(2.055,.145,.711)]
    rows=[]
    for y,z,w in [(-y,z,w) for y,z,w in reversed(half[1:])]+half:
        rows.append([V((x,y,h)) for x,h in ((-w,.249),(-w,z+.022),(-w+.03,z),
                                            (w-.03,z),(w,z+.022),(w,.249))])
    surface(BLACK,rows,'void',closed=True,caps=True,flip=True)
    for side in (-1,1):
        flanks(side)

# Upper skin. The cowl and the rear parcel shelf share their section exactly
# with the first and last rings of the greenhouse.
A, C = -.785, 1.821
BELT=.875
base_x=curve([(A,.826),(-.15,.827),(.49,.825),(1.04,.812),(1.56,.789),(C,.766)])
base_z=curve([(A,.919),(-.33,.934),(.29,.949),(.94,.969),(1.48,.986),(C,.98)])
bend=curve([(A,-.213),(-.43,-.157),(-.08,-.1),(.41,0),(.99,.086),(1.47,.153),(C,.201)])
center_z=curve([(A,.947),(-.55,1.095),(-.32,1.242),(-.13,1.338),(.01,1.389),
                 (.155,1.424),(.365,1.44),(.54,1.438),(.8,1.411),(.995,1.367),
                 (1.245,1.285),(1.50,1.17),(1.705,1.059),(C,1.006)])
top_z=curve([(A,.919),(-.614,1.024),(-.40,1.154),(-.19,1.270),(.01,1.334),
             (.17,1.362),(.39,1.372),(.56,1.368),(.85,1.336),(1.121,1.266),
             (1.37,1.168),(1.615,1.067),(C,.98)])

def lower_rail(side,y):
    return V((side*base_x(y),y,base_z(y)))

def belt_point(side,y,t):
    p=lower_rail(side,y)
    q=skin(side,y,shoulder(y))
    return p.lerp(q,t)+Z*(.009*sin(pi*t))+X*(side*.005*sin(pi*t))

def cabin_side(side,y,z):
    dz=z-base_z(y)
    # Tumblehome increases towards the cant rail.
    embedded=.014*clamp(dz/max(.001,top_z(y)-base_z(y)))**6*smooth(0,.1,dz)
    return V((side*(base_x(y)-.236*dz-.317*dz*dz-embedded),y,z))

def roof(side,y,u):
    edge=cabin_side(side,y,top_z(y))
    crown=center_z(y)
    roll=.06*smooth(0,.25,top_z(y)-base_z(y))
    return V((edge.x*u+side*roll*(u-u**6),y+bend(y)*(1-u*u),
              mix(crown,edge.z,.45*u*u+.55*u**6)))

def outer_edge(end,u):
    q=.905*u+.295*u**5
    s=station(end,q)
    return skin(1,s,shoulder(s))

def deck(side,end,u,v):
    """Transfinite nose or tail patch, with the outer edge constrained to the wing."""
    row=A if end<0 else C
    p=outer_edge(end,u)
    b=roof(1,row,u/BELT) if u<=BELT else belt_point(1,row,(u-BELT)/(1-BELT))
    point=p.lerp(b,v)
    # Lateral crown and the shoulder correction vanish at both join curves.
    edge=outer_edge(end,1).lerp(belt_point(1,row,1),v)
    true_edge=skin(1,edge.y,shoulder(edge.y))
    point+=(true_edge-edge)*u**5
    if end<0:
        rise=(1-exp(-10*v))*(1-v)
        # Paired longitudinal power domes, an inner valley, and two outboard wings.
        power=bell(u,.34+.076*v,.121)*.021-bell(u,.493+.061*v,.049)*.006
        crease=(.020*bell(u,.785,.096)-.011*bell(u,.665,.082))
        point.z+=(1-u**6)*(.054*rise + (power+crease)*smooth(0,.17,v)*(1-smooth(.77,1,v)))
        point.z+=.018*sin(pi*v)*sin(u*pi)**2
    else:
        rise=(1-exp(-7.5*v))*(1-v)
        point.z+=.063*rise*(1-u**4)+.018*sin(pi*v)*sin(u*pi)**2
    point.x*=side
    return point

def patch_normals(fn,us,vs,hint):
    def sample(u,v):
        a=fn(clamp(u+.0005),v)-fn(clamp(u-.0005),v)
        b=fn(u,clamp(v+.0005))-fn(u,clamp(v-.0005))
        n=a.cross(b).normalized()
        return n if n.dot(hint)>0 else -n
    return [[sample(u,v) for u in us] for v in vs]

def panels():
    for side in (-1,1):
        for end in (-1,1):
            us=[0,.105,.194,.257,.299,.346,.391,.433,.471,.502,.535,.571,
                .627,.681,.73,.771,.816,.85,BELT,.92,.956,.982,1]
            vs=([0,.018,.05,.097,.16,.235,.326,.43,.542,.653,.763,.846,.917,.968,1] if end<0
                else [0,.046,.106,.216,.351,.51,.68,.845,1])
            fn=lambda u,v:deck(side,end,u,v)
            ns=patch_normals(fn,us,vs,Z)
            for index in range(len(vs)):
                ns[index][0].x=0
            surface(PAINT,[[fn(u,v) for u in us] for v in vs],normal=Z,normals=ns)
        ys=space(A,C,28)
        surface(PAINT,[[belt_point(side,y,u) for u in (0,.36,.7,.91,1)] for y in ys],normal=Z)
        # The front shut line turns around the outer flanks of the power domes.
        loc=([(u,.081+.014*u) for u in space(0,.641,12)]+[(.677,.096),(.706,.112),(.732,.143)]+
             [(.739+.104*v,v) for v in space(.173,.96,19)]+[(.859,.988),(.875,1.)])
        pipe(BLACK,[deck(side,-1,u,v)+Z*.0007 for u,v in loc],.003,'void',5)
        line=[deck(side,1,.75+.125*v,v)+Z*.001 for v in space(0,1,12)]
        pipe(BLACK,line,.003,'void',5)
        for end in (-1,1):
            # From the arch lip to the outboard tip of each lamp. Keep the
            # rear joint under the filler and independent of the shoulder line.
            pts=[]
            for t in space(0,1,8):
                if end<0:
                    s,z=mix(-1.672,-2.153,t),.686+.035*t*t*(2-t)
                else:
                    s,z=mix(1.690,2.052,t),.678+.041*t*(1.25-.25*t)
                pts.append(skin(side,s,z)+outward(side,s,z)*.0011)
            pipe(BLACK,pts,.00255,'void',4)

WINDOW_START,WINDOW_END=-.694,1.631

def window_edges(y):
    a,b=base_z(y),top_z(y)
    opening=b-a
    f=smooth(-.695,-.48,y)*(1-smooth(1.473,1.636,y))
    lo=a+.008+.012*smooth(.94,1.57,y)
    hi=b-.025-.029*smooth(1.16,1.66,y)
    mid=(hi+lo)/2
    # Round off the front and rear corners of the daylight opening.
    width=max(.004,hi-lo)*(.31+.69*(f**.25))
    return mid-width*.5,mid+width*.5

def side_glass(side,y,t):
    return cabin_side(side,y,mix(*window_edges(y),t))

def roof_span(y):
    return (.954-.059*smooth(-.74,-.13,y)-.013*smooth(.06,.8,y)
            -.042*smooth(1.03,1.68,y)+.024*smooth(1.68,C,y))

def greenhouse():
    side_ys=sorted(set([WINDOW_START,-.679,-.654,-.611,-.55,-.451,-.335,-.24,-.138,-.062,
                        .045,.167,.253,.268,.346,.359,.484,.607,.74,.872,1.005,1.13,1.158,
                        1.254,1.36,1.448,1.518,1.57,1.603,1.622,WINDOW_END]))
    ys=sorted(set([A,-.757,-.735,-.69,-.61,-.53,-.445,-.37,-.29,-.22,-.15,-.079,-.041,
                   .006,.044,.117,.16,.22,.28,.365,.446,.54,.638,.746,.858,.951,1.017,1.056,
                   1.094,1.177,1.29,1.40,1.512,1.613,1.699,1.765,1.798,C]))
    for side in (-1,1):
        for kind,vv in [(PAINT,(0,.4,.8,1))]:
            # Painted A and C pillar panels at either end of the daylight opening.
            for yy in [space(A+.00001,WINDOW_START,4),space(WINDOW_END,C-.00001,5)]:
                surface(kind,[[cabin_side(side,y,mix(base_z(y),top_z(y),v)) for v in vv] for y in yy],
                        normal=side*X)
        for top in (False,True):
            surface(PAINT,[[cabin_side(side,y,mix(window_edges(y)[int(top)],(top_z if top else base_z)(y),t))
                            for t in (0,.5,1)] for y in side_ys],normal=side*X)
        # Frameless front and rear door panes, and a fixed quarter-light.
        for l,r,kind in [(WINDOW_START,.253,WIN),(.253,.359,BLACK),(.359,1.13,WIN),
                         (1.13,1.158,BLACK),(1.158,WINDOW_END,WIN)]:
            band=[y for y in side_ys if l<=y<=r]
            surface(kind,[[side_glass(side,y,t) for t in (0,.255,.52,.77,.938,1)] for y in band],normal=side*X)
        outline=([side_glass(side,y,0) for y in side_ys]+[side_glass(side,y,1) for y in reversed(side_ys)])
        pipe(BLACK,outline,.011,'piano',6,True,X)
        pipe(CHROME,[p+side*X*.008 for p in outline],.00435,'chrome',5,True,X)
        for y in (.266,.347,1.137):
            pipe(BLACK,[side_glass(side,y,h)+side*X*.001 for h in space(0,1,6)],.0025,'seal',4)
        # Dark seals continue under the visible daylight opening.
        surface(CAB,[[lower_rail(side,y)-X*(side*d)-Z*dz for d,dz in
                      ((.004,0),(.047,.011),(.074,.063),(.09,.36),(.112,.726))] for y in [A]+side_ys],
                'leather',normal=-X*side)
        for y0,y1 in ((A,-.704),(.264,.344),(1.598,C)):
            surface(CAB,[[cabin_side(side,y,mix(base_z(y),top_z(y),v))-X*(side*.016)-Z*.009
                          for v in (0,.36,.68,1)] for y in space(y0,y1,3)],'leather',normal=-side*X)
        # Full-width double curvature glass. Black ceramic frit masks the cut edges.
        def roof_row(y,lo,hi,n):
            return [roof(side,y,u) for u in space(lo,hi,n)]
        spans=[(A,-.735,BLACK,'piano'),(-.735,-.079,WIN,'window'),(-.079,.044,BLACK,'piano'),
               (.044,.951,WIN,'roof'),(.951,1.094,BLACK,'piano'),(1.094,1.765,WIN,'window'),
               (1.765,C,BLACK,'piano')]
        for lo,hi,kind,mat in spans:
            strip=[y for y in ys if lo<=y<=hi]
            surface(kind,[roof_row(y,0,roof_span(y),9) for y in strip],mat,normal=Z)
        surface(BLACK,[roof_row(y,roof_span(y),roof_span(y)+.024,1) for y in ys],normal=Z)
        surface(PAINT,[roof_row(y,roof_span(y)+.024,1,3) for y in ys],normal=Z)
        pipe(BLACK,[roof(side,y,roof_span(y)+.022) for y in ys],.0035,'seal',4)
        # A dark textile headliner, a rear shelf and interior trim on the rails.
        surface(CAB,[[roof(side,y,u)-Z*.035 for u in (0,.42,.86,.98)] for y in ys if -.04<y<1.055],
                'leather',normal=-Z)
        surface(CAB,[[roof(side,y,u)-side*X*.017-Z*.024 for u in (.914,.977,1)] for y in ys],
                'leather',normal=-Z)
        # Upholstered A-pillar return wraps from the ceramic frit to the door seal.
        surface(CAB,[[roof(side,y,min(.997,roof_span(y)+du))-side*X*dx-Z*dz
                      for du,dx,dz in ((-.003,.002,.005),(.009,.014,.026),(.043,.014,.034),
                                        (.065,.012,.028),(.077,.006,.011))]
                     for y in ys if y<.045],'leather',normal=-Z)
        for y in (A,C):
            pipe(BLACK,[roof(side,y,u)+Z*.0005 for u in space(0,1,12)],.004,'seal',5)
        for y in (-.727,1.76):
            pipe(BLACK,[roof(side,y,u)-Z*.004 for u in space(0,.94,10)],.009,'piano',4)
        # Stitch the inner A-pillar to the side-window seal, including its foot.
        edge=[]
        for y in [A]+[t for t in side_ys if t<=.045]:
            inner=roof(side,y,.98)-side*X*.018-Z*.025
            seal=side_glass(side,y,1)-side*X*.006-Z*.008 if y>A else lower_rail(side,A)-Z*.026-side*X*.009
            edge.append([inner,inner.lerp(seal,.56)-side*X*.005,seal])
        surface(CAB,edge,'leather',normal=-side*X)
        surface(CAB,[[lower_rail(side,y)-side*X*.009-Z*.008,
                       side_glass(side,y,0)-side*X*.007+Z*.001]
                     for y in side_ys if y<=.045],'seal',normal=-side*X)
        surface(CAB,[[lower_rail(side,y)-side*X*.008-Z*.018,
                      cabin_side(side,y,mix(base_z(y),top_z(y),.85))-side*X*.008-Z*.004]
                     for y in (A,-.741,-.702,-.680)],'leather',normal=-side*X)
        # Slender windscreen wiper and articulated arm at rest.
        wiper=[roof(side,-.736+u*.025,u)+Z*.005 for u in space(.048,.865,10)]
        pipe(BLACK,wiper,.005,'seal',4)
        pipe(BLACK,[roof(side,-.774,.64)+Z*.004,wiper[6],wiper[4]+Z*.007],.007,'carbon',4)

# --- Jewellery, machined alloys and brake packages --------------------------
def star(node,centre,normal,up,r,detail=1,metal='chrome',back=True):
    """Three individually folded arms and a polished circumferential bead."""
    origin=V(centre)
    axis=V(normal).normalized()
    up=(V(up)-axis*axis.dot(up)).normalized()
    lateral=up.cross(axis)
    n=(16,28,48)[detail]
    if back:
        disc(node,origin-axis*r*.024,axis,r*.97,'piano',n)
    if detail==2:
        barrel(node,origin,axis,[(-r*.1,r*.976),(-r*.027,r),(r*.017,r*.993),
                                  (r*.047,r*.965),(r*.044,r*.925),(0,r*.907),(-r*.026,r*.90)],metal,n)
    else:
        barrel(node,origin,axis,[(-r*.025,r),(r*.036,r*.97),(r*.03,r*.892)],metal,n)
    for a in cycle(3):
        d=up*cos(a)+lateral*sin(a)
        w=up*(-sin(a))+lateral*cos(a)
        tip=origin+d*r*.956+axis*r*.031
        hub=origin+axis*r*.151
        lo=origin-d*r*.11-w*r*.188+axis*r*.019
        hi=origin-d*r*.11+w*r*.188+axis*r*.019
        polygon(node,[lo,tip,hub],metal,axis)
        polygon(node,[hi,tip,hub],metal,axis)
        if detail:
            polygon(node,[lo,tip,tip-axis*r*.072,lo-axis*r*.055],'alloy')
            polygon(node,[hi,tip,tip-axis*r*.072,hi-axis*r*.055],metal)

# Small die-cut wordmarks. They are modelled, so they survive material swaps
# without atlases, decals, texture streaming or a dependency on system fonts.
GLYPHS={
    'A': [[(0,0),(.24,1),(.76,1),(1,0),(.76,0),(.58,.77),(.41,.77),(.24,0)],
          [(.17,.26),(.82,.26),(.77,.44),(.22,.44)]],
    'M': [[(0,0),(0,1),(.27,1),(.5,.38),(.73,1),(1,1),(1,0),(.79,0),(.79,.56),
           (.57,0),(.43,0),(.21,.56),(.21,0)]],
    'G': [[(1,.74),(.27,.74),(.21,.68),(.21,.26),(.28,.22),(.775,.22),(.775,.375),(.49,.375),
           (.49,.59),(1,.59),(1,0),(.12,0),(0,.125),(0,.86),(.15,1),(1,1)]],
    'T': [[(0,1),(1,1),(1,.76),(.605,.76),(.605,0),(.395,0),(.395,.76),(0,.76)]],
    '6': [[(.97,1),(.97,.79),(.245,.79),(.205,.61),(.88,.61),(1,.49),(1,.115),
            (.883,0),(.124,0),(0,.112),(0,.85),(.17,1)],[(.19,.198),(.81,.198),(.81,.418),(.19,.418)]],
    '3': [[(0,1),(.88,1),(1,.89),(1,.63),(.88,.503),(1,.39),(1,.12),(.87,0),(0,0),
           (0,.208),(.78,.208),(.78,.39),(.21,.39),(.21,.596),(.78,.596),(.78,.79),(0,.79)]],
    'S': [[(1,1),(1,.79),(.21,.79),(.21,.606),(.87,.606),(1,.482),(1,.13),(.87,0),
           (0,0),(0,.21),(.784,.21),(.784,.397),(.12,.397),(0,.51),(0,.87),(.12,1)]],
    'V': [[(0,1),(.238,1),(.5,.243),(.762,1),(1,1),(.67,0),(.33,0)]],
    '8': [[(0,.87),(.133,1),(.865,1),(1,.87),(1,.12),(.87,0),(.13,0),(0,.13)],
          [(.21,.19),(.79,.19),(.79,.413),(.21,.413)],[(.21,.605),(.79,.605),(.79,.808),(.21,.808)]],
    'P': [[(0,0),(0,1),(.86,1),(1,.87),(1,.46),(.87,.336),(.214,.336),(.214,0)],
          [(.21,.535),(.79,.535),(.79,.80),(.21,.80)]],
    'E': [[(0,0),(0,1),(1,1),(1,.8),(.224,.8),(.224,.599),(.85,.599),(.85,.397),
            (.224,.397),(.224,.20),(1,.20),(1,0)]],
    'X': [[(0,1),(.276,1),(.5,.658),(.73,1),(1,1),(.666,.5),(1,0),(.73,0),(.5,.34),
           (.263,0),(0,0),(.34,.5)]],
    'I': [[(.28,0),(.28,1),(.72,1),(.72,0)]],
    'B': [[(0,0),(0,1),(.86,1),(1,.87),(1,.63),(.88,.505),(1,.394),(1,.1),(.89,0)],
          [(.21,.19),(.79,.19),(.79,.413),(.21,.413)],[(.21,.605),(.79,.605),(.79,.808),(.21,.808)]],
    'U': [[(0,1),(.22,1),(.22,.23),(.78,.23),(.78,1),(1,1),(1,.13),(.87,0),(.13,0),(0,.13)]],
    'R': [[(0,0),(0,1),(.86,1),(1,.87),(1,.46),(.83,.32),(1,0),(.724,0),(.56,.323),(.214,.323),(.214,0)],
          [(.21,.535),(.79,.535),(.79,.80),(.21,.80)]],
    'O': [[(0,.87),(.133,1),(.865,1),(1,.87),(1,.12),(.87,0),(.13,0),(0,.13)],
          [(.21,.21),(.79,.21),(.79,.79),(.21,.79)]]}

def word(node,text,center,a,b,mat='chrome',italic=.177,stripes=False):
    # a and b are the half-width and half-height, including the prefix.
    units=len(text)*1.16-.16+stripes*1.45
    def pt(x,y,d=0):
        return V(center)+a*(2*(x+(y-.5)*italic)/units-1)+b*(2*y-1)+a.cross(b).normalized()*d
    if stripes:
        for i in range(5):
            x=i*.28
            w=.091+.031*i
            polygon(node,[pt(x,0),pt(x+w,0),pt(x+w+.215,1),pt(x+.215,1)],mat,a.cross(b))
    for i,char in enumerate(text):
        start=i*1.16+stripes*1.45
        for j,poly in enumerate(GLYPHS.get(char,[])):
            polygon(node,[pt(start+u,v,.00022*j) for u,v in poly],mat if j==0 else 'void',a.cross(b))

def rotor(node,axis):
    # Three staggered annular courses of through-drilled holes. Every aperture
    # has its own topology. The ventilated backing disc sits behind the holes.
    du,dv=plane_axes(axis)
    offset=.066
    sector=TAU/18
    b=PARTS[node]
    def radial(r,a):
        return axis*offset+(du*cos(a)+dv*sin(a))*r
    for ring,(ri,ro) in enumerate(((.103,.139),(.139,.17),(.17,.201))):
        for j in range(18):
            a=sector*(j+ring*.216)
            mid=(ri+ro)/2
            v=du*cos(a)+dv*sin(a)
            w=-du*sin(a)+dv*cos(a)
            hole=ellipse(axis*offset+v*mid,v*.0046,w*.0046,6)
            border=[radial(ro,a),radial(ro,a+sector/2),radial(ri,a+sector/2),radial(ri,a),
                    radial(ri,a-sector/2),radial(ro,a-sector/2)]
            ids=b.add(border+hole)
            for k in range(6):
                l=(k+1)%6
                b.face((ids[k],ids[l],ids[l+6],ids[k+6]),'rotor')
    barrel(node,O,axis,[(.025,.199),(.057,.201),(.0659,.201)],['carbon','alloy'],36)
    disc(node,axis*.055,axis,.200,'void',36)
    barrel(node,O,axis,[(.043,.106),(.067,.106),(.072,.097),(.077,.082)],'carbon',32)
    disc(node,axis*.076,axis,.082,'alloy',24)
    # A thin polished radius around the perimeter of the disc.
    barrel(node,O,axis,[(.066,.201),(.06605,.1985)],'cut',36)

def forged_wheel(corner):
    node='WheelSpin_'+corner
    side=1 if corner[-1]=='L' else -1
    axis=side*X
    # Radius is exact at all four cardinal samples. The shoulder returns
    # into a rim protector, with the bead tucked beneath the machined lip.
    ext=.126 if corner[0]=='F' else .117
    tyre=[(-.141,.253),(-.146,.311),(-.14,.337),(-.122,.351),(-.1,.355),
          (.026,.355),(.031,.35),(.036,.355),
          (ext-.032,.355),(ext-.014,.351),(ext-.004,.34),(ext,.316),(ext-.001,.29),
          (ext-.006,.28),(ext-.004,.273),(ext-.011,.263)]
    barrel(node,O,axis,tyre,'tyre',56)
    barrel(node,O,axis,[(ext,.307),(ext+.0011,.304),(ext,.302)],'seal',56)
    # Moulded tread blocks wrap around the tyre shoulder.
    for j,a in enumerate(cycle(48)):
        def tread(x,r,ang):
            return axis*x+(Y*cos(ang)+Z*sin(ang))*r
        polygon(node,[tread(ext-.059,.355,a-.064),tread(ext-.012,.351,a),tread(ext-.005,.339,a+.009),
                      tread(ext-.013,.351,a+.013),tread(ext-.059,.355,a-.051)],'seal')
    lip=ext-.003
    barrel(node,O,axis,[(-.141,.254),(-.128,.267),(lip-.015,.268),(lip-.002,.271),
                         (lip+.002,.269),(lip+.002,.263),(lip-.002,.256),(lip-.014,.248),(-.14,.254)],
           ['rim','seal','rim','cut','cut','rim','rim','carbon'],48)
    rotor(node,axis)
    # Five pairs of milled, tapered spokes. Each has a continuous polished face
    # and graphite recessed walls, with concavity increasing towards the hub.
    for j,a in enumerate(cycle(5,pi*.5)):
        for branch in (-1,1):
            rows=[]
            cross=[(-1,-.018),(-1,-.004),(-.79,0),(.78,0),(1,-.003),(1,-.018)]
            for radius,off,w,d in [(.051,.22,.012,.089),(.083,.235,.014,.097),
                                   (.124,.258,.011,lip-.008),(.237,.346,.0087,lip+.0001),
                                   (.259,.362,.011,lip-.006)]:
                ang=a+branch*off
                v=Y*cos(ang)+Z*sin(ang)
                tangent=axis.cross(v)
                rows.append([axis*(d+depth)+v*radius+tangent*(k*w) for k,depth in cross])
            b=PARTS[node]
            indices=[b.add(row) for row in rows]
            for l,r in zip(indices,indices[1:]):
                for i in range(len(cross)):
                    m=(i+1)%len(cross)
                    b.face((l[i],r[i],r[m],l[m]),'cut' if i==2 else 'rim',i in (1,2,3))
    barrel(node,O,axis,[(.069,.074),(.085,.076),(.098,.068),(.098,.036),(.1,.034)],
           ['rim','rim','rim','cut'],30)
    disc(node,axis*.0993,axis,.034,'piano',24)
    star(node,axis*.101,axis,Z,.027,0,'chrome',False)
    for angle in cycle(5,pi*.5):
        bolt=(Y*cos(angle)+Z*sin(angle))*.0505
        disc(node,bolt+axis*.0983,axis,.0105,'void',10)
        barrel(node,bolt,axis,[(.0985,.0078),(.103,.0076),(.104,.0061)],'alloy',6,True)
    # Inflation valve in a gap between spokes.
    barrel(node,Z*.234,axis,[(lip-.01,.0045),(lip+.003,.0035)],'seal',6,True)

def fixed_caliper(corner):
    node='Caliper_'+corner
    axis=X*(1 if corner[-1]=='L' else -1)
    direction=Y*(1 if corner[0]=='F' else -1)
    # Tangential section through a non-rotating, curved six-piston housing.
    rows=[]
    for t in (-1,-.91,-.64,-.32,0,.32,.64,.91,1):
        a=t*(.51 if corner[0]=='F' else .445)+.09
        v=direction*cos(a)+Z*sin(a)
        w=1-.32*abs(t)**6
        rows.append([axis*x+v*(.174+(r-.174)*w) for r,x in
                     ((.138,.070),(.135,.081),(.143,.087),(.198,.087),(.212,.08),(.216,.045),(.205,.023),(.199,.069))])
    surface(node,rows,'red',closed=True,caps=True,normal=axis)
    for d in (-1,1):
        pt=direction*.168+Z*(d*.054+.015)
        disc(node,axis*.0873+pt,axis,.006,'carbon',8)
        disc(node,axis*.0877+pt,axis,.0035,'alloy',6)
    word(node,'AMG',axis*.088+direction*.17+Z*.015,Z*.046,axis.cross(Z)*.008,'chrome',stripes=True)

def wheels():
    for c in AXLES:
        forged_wheel(c)
        fixed_caliper(c)

# --- Front and rear optical benches ----------------------------------------
def cap(end,q,z,d=0):
    """Project detail onto the cap, preserving lens height as depth changes."""
    p=facepoint(end,q,z)
    a=(1 if q>=0 else -1)*1.49*smooth(.42,1.208,abs(q))
    return p+V((sin(a),end*cos(a),0))*d

def reflector(end,side,q,z,r,d):
    center=cap(end,side*q,z,d)
    direction=(cap(end,side*q,z,d+.02)-center+Z*.003).normalized()
    a,b=plane_axes(direction)
    barrel(BLACK,center,direction,[(-.01,r),(-.002,r*1.03),(.0015,r*.889),
           (-.001,r*.731),(-.004,r*.662)],['piano','alloy','chrome','iris'],18)
    barrel(BLACK,center,direction,[(-.004,r*.68),(.003,r*.52),(.004,r*.425)],['iris','chrome'],16)
    disc(BLACK,center+direction*.0025,direction,r*.503,'iris',16)
    barrel(BEAM,center,direction,[(.003,r*.4),(.006,r*.328),(.007,r*.208)],None,14,True)
    pipe(CHROME,[center+direction*.0055+a*(r*k)+b*(r*(.54-.18*k*k)) for k in space(-.8,.8,5)],
         .0017,'alloy',4)

def headlamps(side):
    # The narrowed outboard corners continue into the front wheel arch/bumper seam.
    data=[(.508,.647,.651),(.536,.614,.661),(.573,.566,.67),(.597,.55,.677),
          (.625,.545,.683),(.687,.546,.694),(.759,.55,.706),(.816,.562,.715),
          (.858,.586,.719),(.912,.631,.724),(.963,.679,.727),(1.012,.721,.728)]
    lo,hi=[curve([(p[0],p[i]) for p in data]) for i in (1,2)]
    values=sorted([k[0] for k in data]+[.584,.612,.837])
    def at(q,z,d=0):
        return cap(-1,side*q,z,d)
    def point(q,t,d):
        return at(q,mix(lo(q),hi(q),t),d)
    rim=[point(q,0,.011) for q in values]+[point(q,1,.011) for q in reversed(values)]
    normal=V((side*.6,-.8,.24))
    surface(BLACK,[[point(q,t,.007) for q in values] for t in (0,.22,.53,.79,1)],'void',normal=normal)
    pipe(BLACK,rim,.008,'piano',6,True,Z)
    surface(BLACK,[rim,[p+Y*.014-side*X*.008 for p in rim]],'seal',closed=True)
    # The outer lens is independent of the light guides and the reflector cups.
    surface(FRONT,[[point(q,t,.016+.025*sin(pi*t)**.72*max(0,sin(pi*(q-.508)/.504))**.46)
                    for q in values] for t in (0,.125,.305,.51,.716,.9,1)],normal=normal)
    for q,z,r in ((.649,.608,.0385),(.767,.627,.0465)):
        reflector(-1,side,q,z,r,.022)
    # Two-stage chrome light guide with an asymmetric hockey-stick return.
    line=[(.949,.707),(.868,.701),(.81,.695),(.752,.686),(.687,.676),(.63,.666),
          (.581,.653),(.549,.642),(.551,.634),(.589,.588),(.608,.573),(.63,.57),(.688,.572)]
    pipe(CHROME,[at(q,z,.017) for q,z in line],.0108,'chrome',6)
    pipe(DRL,[at(q,z,.023) for q,z in line],
         [.002,.005,.006,.0075,.0075,.0075,.007,.006,.006,.006,.006,.005,.003],None,7)
    # Polished, chamfered projector brows and matrix facets inside the housing.
    for q,z,w in ((.65,.608,.048),(.765,.628,.055)):
        brow=[(-1,.33),(-.75,.78),(-.55,.89),(.53,.92),(.82,.68),(1,-.09)]
        pipe(CHROME,[at(q+dx*w,z+dz*w,.020) for dx,dz in brow],.0028,'alloy',4)
        for k in (-1,0,1):
            t=q+k*.016
            if z-.041>lo(t):
                pipe(CHROME,[at(t-.005,z-.038,.016),at(t+.005,z-.038,.016)],.002,'chrome',4)
    for j in range(4):
        q=.816+j*.018
        pipe(CHROME,[at(q,.613+j*.013,.014),at(q+.018,.653+j*.007,.016)],.0022,'alloy',4)
    pipe(LEFT if side>0 else RIGHT,[at(q,lo(q)+.017,.017) for q in (.787,.816,.858,.882,.902)],
         .004,None,5)
    pipe(BLACK,[at(q,lo(q)+.007,.018) for q in values[3:-2]],.0021,'alloy',4)

GRILLE=[(0,.404,.68),(.115,.404,.679),(.255,.407,.675),(.373,.411,.67),
        (.418,.414,.664),(.447,.419,.647),(.483,.426,.605),(.509,.435,.564),
        (.531,.448,.522),(.54,.464,.49),(.541,.473,.479)]
grille_bottom,grille_top=[curve([(p[0],p[i]) for p in GRILLE]) for i in (1,2)]

def panamericana():
    def g(q,z,d):
        return cap(-1,q,z,d)
    qq=[-q for q,_,_ in GRILLE[:0:-1]]+[q for q,_,_ in GRILLE]
    def row(v,d):
        return [g(q,mix(grille_bottom(abs(q)),grille_top(abs(q)),v),d) for q in qq]
    surface(BLACK,[row(v,.0055) for v in (0,.17,.366,.52,.73,.87,1)],'void',normal=-Y)
    border=row(0,.011)+list(reversed(row(1,.011)))
    pipe(BLACK,border,.010,'piano',6,True,Y)
    pipe(CHROME,[p-Y*.005 for p in border],.0031,'alloy',5,True,Y)
    # Open hexagonal lattice, kept behind the bright vertical bars.
    step=.0225
    for i in range(-15,16):
        for j in range(-3,4):
            x,z=i*1.5*step,.541+(j+.5*(i%2))*sqrt(3)*step
            if abs(x)+step>.533 or x*x+(z-.539)**2<.119**2:
                continue
            if not (grille_bottom(abs(x)+step)+.018<z<grille_top(abs(x)+step)-.018):
                continue
            surface(BLACK,[[g(x+r*cos(a),z+r*sin(a),.0086) for a in cycle(6)] for r in (step,step-.00185)],
                    'rim',closed=True,normal=-Y,soft=False)
    for side in (-1,1):
        for i in range(8):
            x=.033+.0625*i
            lo=grille_bottom(x)+.004
            hi=grille_top(x)-.006
            sections=[(lo,hi)]
            if x<.126:
                dz=sqrt(.126**2-x**2)
                sections=[(lo,.54-dz),(.54+dz,hi)]
            for start,finish in sections:
                if finish-start<.003:
                    continue
                rows=[]
                for z in space(start,finish,6 if i>1 else 2):
                    t=clamp((z-lo)/(hi-lo))
                    q=side*x*(1+.029*(.48-t))
                    h=.012+.0085*sin(pi*t)
                    rows.append([g(q+w,z,h+d) for w,d in
                                 ((-.0068,-.012),(-.0048,-.001),(-.002,.001),(.0028,.001),(.0048,-.0005),(.0068,-.012))])
                surface(CHROME,rows,'chrome',normal=-Y)
    # Slight rake, and a separate badge mounted on the slats.
    axis=V((0,-1,.153)).normalized()
    star(CHROME,(0,-2.5002,.54),axis,Z,.124,2)
    badge=g(.362,.499,.026)
    block(BLACK,badge,(X*.048,Y*.002,Z*.012),'piano')
    word(CHROME,'AMG',badge-Y*.0024,X*.043,Z*.0073,stripes=True)
    p=deck(1,-1,0,.047)
    n=X.cross(deck(1,-1,0,.048)-deck(1,-1,0,.046)).normalized()
    barrel(CHROME,p,n,[(-.007,.0355),(.002,.035),(.003,.032)],'chrome',28)
    star(CHROME,p+n*.004,n,Y,.031,1)

def intakes():
    # Central lower air inlet and straked side ducts. The return profiles curve
    # back around the bumper independently of the leading splitter.
    half=[(0,.144,.331),(.227,.144,.333),(.347,.144,.33),(.387,.144,.323),
          (.428,.145,.301),(.462,.146,.264),(.51,.148,.201),(.537,.152,.16)]
    full=[(-q,l,h) for q,l,h in half[:0:-1]]+half
    def lower(v,d):
        return [cap(-1,q,mix(l,h,v),d) for q,l,h in full]
    surface(BLACK,[lower(t,.008) for t in (0,.32,.65,1)],'void',normal=-Y)
    outline=lower(0,.024)+lower(1,.024)[::-1]
    pipe(BLACK,outline,.015,'piano',6,True,Y)
    pipe(CHROME,lower(1,.039),.004,'alloy',5)
    for side in (-1,1):
        for i in range(1,10):
            q=i*.044
            height=.303 if i==9 else .324
            pipe(BLACK,[cap(-1,side*q,z,.014) for z in (.151,.231,height)],.004,'carbon',4)
        for z in (.203,.26):
            pipe(BLACK,[cap(-1,side*q,z,.013) for q in space(0,.44,7)],.0035,'seal',4)
        # Inner and outer extremities converge at different heights.
        opening=[(.467,.322,.327),(.474,.304,.339),(.521,.249,.36),(.589,.183,.388),
                 (.612,.169,.396),(.638,.164,.404),(.718,.162,.41),(.79,.164,.401),
                 (.843,.167,.382),(.873,.172,.364),(.9,.18,.34),(.924,.19,.314),
                 (.943,.206,.288),(.961,.233,.254),(.963,.24,.245)]
        def duct(t,d):
            return [cap(-1,side*q,mix(a,b,t),d) for q,a,b in opening]
        surface(BLACK,[duct(v,.007) for v in (0,.26,.49,.7,.87,1)],'void',normal=side*X-Y)
        internal=duct(0,.012)+duct(1,.012)[::-1]
        external=duct(0,.024)+duct(1,.023)[::-1]
        surface(BLACK,[internal,external],'carbon',closed=True,normal=Z)
        pipe(BLACK,external,.011,'piano',7,True,Z)
        pipe(PAINT,[cap(-1,side*q,z,.030) for q,z in [(.486,.302),(.521,.263),(.589,.19),
             (.612,.174),(.638,.166),(.718,.162),(.79,.164),(.843,.167)]],
             [.009,.02,.021,.018,.015,.011,.008,.005],None,7)
        for z,l,r in [(.211,.599,.936),(.266,.555,.94),(.321,.537,.908),(.369,.597,.843)]:
            surface(BLACK,[[cap(-1,side*q,z+h,d) for q in space(l,r,6)] for h,d in
                            [(-.007,.009),(-.003,.023),(.004,.024),(.007,.01)]],'piano',normal=-Y)
        for q in (.706,.809):
            pipe(BLACK,[cap(-1,side*q,z,.012) for z in (.175,.255,.321,.393)],.005,'carbon',4)
        # Ultrasonic sensor, flush with the painted bumper.
        p=cap(-1,side*.95,.484,.002)
        a=(cap(-1,side*.95,.484,.01)-p).normalized()
        barrel(BLACK,p,a,[(0,.013),(.001,.011)],'seal',12)
        disc(PAINT,p+a*.0011,a,.011,None,12)
    # A continuous, broad splitter profile with a small kick at the outside.
    tips=[1.067,1.094,1.111,1.12]
    qs=[-q for q in reversed(tips)]+space(-1.02,1.02,34)+tips
    def blade(q,z,d):
        turn=smooth(1.034,1.124,abs(q))
        p=cap(-1,q,mix(z,.146,turn*.74),mix(d,-.012,turn))
        p.z+=.019*smooth(.76,1.12,abs(q))+.006*turn
        return p
    surface(BLACK,[[blade(q,z,d) for q in qs] for z,d in
                   [(.153,-.012),(.157,.059),(.15,.073304),(.131,.074),(.121,.055),(.119,-.095)]],
            ['piano','piano','carbon','piano','seal'],normal=-Y)

def front():
    panamericana()
    intakes()
    for side in (1,-1):
        headlamps(side)

# --- Four-door fastback tail ------------------------------------------------
def rear_lamps(side):
    data=[(.295,.731,.739),(.351,.716,.768),(.399,.706,.785),(.481,.702,.792),
          (.576,.704,.798),(.681,.706,.805),(.775,.712,.809),(.853,.716,.806),
          (.918,.72,.799),(.98,.722,.782),(1.053,.721,.751),(1.114,.714,.721)]
    qs=[a for a,_,_ in data]
    lo,hi=[curve([(p[0],p[k]) for p in data]) for k in (1,2)]
    def light(q,t,d):
        return cap(1,side*q,mix(lo(q),hi(q),t),d)
    normal=V((side*.59,.8,.31))
    def shelf(t,d):
        return [light(q,t,d) for q in qs]
    surface(BLACK,[shelf(t,.006) for t in (0,.2,.56,.82,1)],'oxblood',normal=normal)
    outline=shelf(0,.009)+shelf(1,.009)[::-1]
    pipe(BLACK,outline,.006,'piano',5,True,Y)
    surface(BACK,[[light(q,v,.012+.013*sin(v*pi)*max(0,sin((q-.295)/.819*pi))**.5)
                   for q in qs] for v in (0,.19,.543,.84,1)],normal=normal)
    # Wraparound fibre optic signature and secondary faceted LED brake guide.
    line=([(.343,.52),(.387,.754)]+[(q,.827) for q in qs[3:-2]]+[(1.033,.68),(1.059,.43),
          (1.018,.295)]+[(q,.18) for q in qs[-4:2:-1]]+[(.41,.24),(.343,.52)])
    pipe(TAIL,[light(q,v,.016) for q,v in line],.0058,None,6)
    stripe=[.406,.481,.576,.681,.775,.853,.918,.958]
    pipe(BLACK,[light(q,.51,.012) for q in stripe],.012,'void',5)
    pipe(STOP,[light(q,.32,.0145) for q in stripe[1:]],.0051,None,5)
    pipe(REV,[light(q,.535,.0165) for q in stripe[:4]],.0055,None,5)
    pipe(LEFT if side>0 else RIGHT,[light(q,.535,.0165) for q in stripe[3:]],.0046,None,5)
    for q in space(.492,.925,16):
        surface(STOP,[[light(q+offset+.009*v,.292+v*.104,.0175) for offset in (0,.012)]
                      for v in (0,1)],normal=normal,soft=False)
    pipe(BLACK,[light(.595,t,.022) for t in (0,.46,1)],.00225,'seal',4)
    # Liftgate separation runs through the optical bench and into the deck.
    pipe(BLACK,[cap(1,side*q,z,.002) for q,z in ((0,.738),(.117,.737),(.22,.736),(.296,.735))],
         .003,'void',5)
    p=deck(side,1,.75,0)
    pipe(BLACK,[light(.595,1,.008),cap(1,side*.632,.837,.002),cap(1,side*.695,.874,.002),p],
         .003,'void',5)
    line=[cap(1,side*q,.39+.015*(q-.52),.006) for q in (.415,.46,.58,.68,.731,.755)]
    pipe(BLACK,line,[.004,.012,.014,.013,.01,.003],'piano',5)
    pipe(BLACK,[p+Y*.007 for p in line],[.002,.008,.009,.009,.007,.001],'oxblood',5)
    duct=[(.794,.603),(.868,.592),(.936,.568),(.992,.523),(1.032,.465),(1.055,.406),(1.056,.363),(1.036,.345)]
    pipe(BLACK,[cap(1,side*q,z,.006) for q,z in duct],[.003,.007,.012,.015,.017,.019,.015,.002],'void',6)
    pipe(PAINT,[cap(1,side*q+.009*side,z+.01,.008) for q,z in duct],
         [.004,.008,.012,.014,.014,.015,.011,.003],None,6)

def outlet(side,q):
    # A pressed, trapezoidal double-wall stainless finisher. The inner tunnel
    # terminates in a dark surface, so it never exposes the floor.
    base=cap(1,side*q,.222,.117)
    n=V((side*(.155+(q-.55)*.93),1,-.018)).normalized()
    u=Z.cross(n).normalized()
    v=n.cross(u)
    profile=[(-1,.57),(-.95,.865),(-.78,1),(.74,1),(.928,.86),(1,.61),(.98,-.59),
             (.932,-.852),(.768,-1),(-.73,-1),(-.926,-.882),(-1,-.592)]
    def ring(d,k):
        return [base+n*d+u*((x+side*y*.158)*.069*k)+v*(y*.0437*k) for x,y in profile]
    rows=[ring(d,k) for d,k in ((-.085,.988),(-.006,1.04),(.001,1),(.004,.934),
                               (.002,.836),(-.003,.798),(-.052,.766))]
    surface(CHROME,rows,['carbon','chrome','chrome','chrome','alloy','carbon'],closed=True,flip=True)
    polygon(BLACK,ring(-.034,.817),'void',n)

def diffuser():
    tips=[1.09,1.123,1.142,1.154,1.16]
    qs=[-q for q in reversed(tips)]+space(-1.04,1.04,34)+tips
    def profile(q,t):
        turn=smooth(1.084,1.164,abs(q))
        z0=.122+.029*smooth(.3,1.13,abs(q))+.013*turn
        z1=.332+.034*(1-smooth(.24,.81,abs(q)))-.089*smooth(.791,1.18,abs(q))-.034*turn
        z=mix(z0,z1,t)
        depth=.018+.048*sin(t*pi)*(1-smooth(.82,1.17,abs(q)))
        return cap(1,q,z,depth-.036*smooth(1.125,1.16,abs(q)))
    surface(BLACK,[[profile(q,t) for q in qs] for t in (0,.105,.265,.48,.714,.946,1)],
            ['seal','carbon','carbon','piano','piano','carbon'],normal=Y)
    pipe(BLACK,[profile(q,1) for q in qs],.009,'piano',5,False,Y)
    pipe(BLACK,[profile(q,.065) for q in qs],.011,'piano',5,False,Y)
    for side in (-1,1):
        for q in (.515,.672):
            outlet(side,q)
        for q in (.116,.284,.376):
            y=2.465-q*.201
            mid=V((q*side,y,.162))
            rows=[]
            for dx in (-.008,.008):
                rows.append([mid+X*dx+Y*y0+Z*z for y0,z in
                             ((-.363,-.04),(-.336,.019),(-.042,.121),(.016,.119),(.005,-.012),(-.016,-.044))])
            surface(BLACK,rows,'carbon',closed=True,soft=False,caps=True,flip=True)
        pts=[cap(1,side*q,z,.039909) for q,z in ((0,.306),(.196,.305),(.321,.295),(.373,.272),(.424,.195),(.44,.154))]
        pipe(BLACK,pts,.012,'piano',6)
        for q in (.79,1.125):
            p=cap(1,side*q,.51,.002)
            n=(cap(1,side*q,.51,.022)-p).normalized()
            barrel(BLACK,p,n,[(0,.012),(.001,.01)],'seal',10)
            disc(PAINT,p+n*.0011,n,.01,None,10)

def deployable_wing():
    """Stowed geometry. The game lifts by .103 m and pitches through .157 rad.
    The longer buried sliders also remain engaged during the .43 rad air brake.
    """
    origin=V(HINGE)
    rows=[]
    for u in space(-.745,.745,28):
        k=abs(u/.745)
        leading=.68-.07*k*k
        trailing=.104+.077*k**4
        rows.append([deck(1 if u>=0 else -1,1,abs(u),mix(leading,trailing,t))-origin+Z*h
                     for t,h in ((0,.001),(.04,.008),(.28,.012),(.64,.016),(.93,.019),
                                 (1,.016),(1,.006),(.96,-.003),(.40,-.008),(.04,-.007))])
    surface(AERO,rows,'paint',closed=True,caps=True,flip=True)
    for s in (-1,1):
        # The guide covers stay with the boot. The blades slide inside them.
        # Follow the lid's crown so the guides clear the stowed upper skin.
        guide=[]
        for v,width,h in ((.626,.72,-.003),(.616,.95,.002),(.60,1,.004),
                          (.51,1,.004),(.43,1,.004),(.351,1,.004),(.28,1,.004),
                          (.216,1,.004),(.16,1,.004),(.137,.95,.003),(.126,.72,-.003)):
            u=.501+.024*(v-.38)
            guide.append([deck(s,1,u+offset*width,v)+Z*min(h,edge)
                          for offset,edge in ((-.042,-.003),(-.038,.002),(-.032,.004),
                                              (.032,.004),(.038,.002),(.042,-.003))])
        surface(BLACK,guide,'piano',normal=Z)
        for distance in (.025,.086):
            rods=[]
            for dz,dy in ((-.247,-.056),(-.135,-.031),(-.06,-.018),(.003,0)):
                rods.append(ellipse((s*.452,dy+distance,dz),X*.021,Y*.016,8,.55))
            surface(AERO,rods,'carbon',closed=True,caps=True)
        # Cant the upper bracket along the underside of the aerofoil.
        block(AERO,(s*.452,.058,-.011),(X*.035-Z*(s*.003),Y*.055-Z*.009,Z*.008),'piano')

def rear():
    for side in (-1,1):
        rear_lamps(side)
    # High-mounted third stop lamp, seen through the rear window.
    pipe(STOP,[roof(1 if x>=0 else -1,1.708,abs(x))-Z*.012 for x in space(-.374,.374,16)],.007,None,6)
    # The roundel is nested in the sloped liftgate.
    n=V((0,1,.579)).normalized()
    star(CHROME,cap(1,0,.822,.0065),n,Z,.056,1,'chrome',False)
    for side in (-1,1):
        p=cap(1,side*.431,.844,.008)
        a=(cap(1,side*.426,.844)-cap(1,side*.436,.844)).normalized()*side
        b=(cap(1,side*.431,.854)-cap(1,side*.431,.834)).normalized()
        if side>0:
            word(CHROME,'AMG',p,a*.088,b*.0135,stripes=True)
        else:
            word(CHROME,'GT 63 S',p,a*.106,b*.0135)
    # Display plate inset under the swage, with a small rear-view camera.
    pos=V((0,2.474,.459))
    pad(BLACK,pos,(-X*.266,Z*.071,Y*.008),'piano',16,.2)
    block(BLACK,pos+Y*.009,(-X*.253,Z*.059,Y*.002),'void')
    word(CHROME,'APEX',pos+Y*.0113,-X*.149,Z*.029,'alloy',.21)
    for x in (-.229,.229):
        disc(CHROME,pos+X*x+Y*.0115,Y,.005,'alloy',8)
    barrel(BLACK,(0,2.482,.573),Y,[(-.02,.018),(.011,.017),(.013,.013)],'piano',12,True)
    disc(BLACK,(0,2.496,.573),Y,.008,'iris',10)
    diffuser()
    deployable_wing()

# --- Side closures, mirror pods and fender marks ----------------------------
def door_gaps(side):
    lines=[
      [(-.735,.87),(-.739,.811),(-.735,.692),(-.704,.444),(-.70,.308),(-.714,.238)],
      [(.292,.88),(.295,.816),(.308,.68),(.306,.485),(.294,.244)],
      [(1.191,.9),(1.238,.864),(1.263,.812),(1.209,.725),(1.106,.574),
       (.995,.384),(.949,.303),(.896,.264),(.824,.252)]]
    for shape in lines:
        y0=shape[0][0]
        rails=[belt_point(side,y0,t)+side*X*.0007 for t in (0,.37,.72,.9,1)]
        shape[0]=(y0,shoulder(y0))
        pts=path(shape,5)
        contour=rails+[skin(side,y,z)+outward(side,y,z)*.001 for y,z in pts[1:]]
        pipe(BLACK,contour,.00265,'void',5)
    gap=[flank(side,y,.236+.012*(y+.714)/1.538+.005*y*y,.0009) for y in space(-.714,.824,17)]
    pipe(BLACK,gap,.00235,'void',4)
    # Fuel filler on the passenger quarter.
    if side<0:
        points=[(1.644+.111*signedpow(cos(a),.6),.833+.055*signedpow(sin(a),.62)) for a in cycle(24)]
        pipe(BLACK,[skin(side,y,z)+outward(side,y,z)*.0007 for y,z in points],.002,'seal',4,True,X)

def handle(side,y,z):
    # A recessed finger pocket beneath a flush, two-finish pull.
    angles=cycle(18)
    def ring(r,h):
        return [flank(side,y+.092*r*cos(a),z+.032*r*sin(a)+.002*cos(a),h) for a in angles]
    surface(BLACK,[ring(1,.0005),ring(.91,.0022),ring(.73,.0025)],'carbon',closed=True,normal=X*side)
    polygon(BLACK,ring(.73,.0024),'void',X*side)
    rows=[]
    for t in (-1,-.91,-.68,-.23,.53,.83,.93,1):
        k=1-.61*t**6
        pos=flank(side,y+.099*t,z+.003+.002*t,.005+.013*(1-t*t))
        rows.append(ellipse(pos,side*X*(.009*k),Z*(.013*k),8,.52))
    surface(BLACK,rows,'piano',closed=True,caps=True,flip=side>0)
    pipe(CHROME,[flank(side,y+.097*t,z+.009+.002*t,.014+.012*(1-t*t)) for t in space(-1,1,8)],
         .004,'chrome',4)
    pipe(BLACK,[flank(side,y+.066,z+d,.022) for d in (-.005,.011)],.0014,'seal',4)

def wing_vent(side):
    # The front wing carries a satin-edged, blade-shaped side extractor.
    def contour(scale,h):
        return [flank(side,-.926+scale*(.11*signedpow(cos(t),.62)+.008*sin(t)),
                      .779+.01*cos(t)+.029*scale*signedpow(sin(t),.66),h) for t in cycle(20)]
    surface(CHROME,[contour(1,-.001),contour(.986,.0045),contour(.912,.0068),contour(.844,.004)],
            ['piano','chrome','alloy'],closed=True,normal=side*X)
    surface(BLACK,[contour(.86,.004),contour(.51,.005),contour(.05,.0055)],'void',closed=True,normal=X*side)
    pipe(CHROME,[flank(side,y,.78+.085*(y+.926),.008) for y in space(-1.014,-.836,8)],.003,'alloy',5)
    p=flank(side,-.915,.728,.004)
    direction=(flank(side,-.909,.7285)-flank(side,-.921,.7275)).normalized()*side
    up=(flank(side,-.915,.737)-flank(side,-.915,.719)).normalized()
    word(CHROME,'V8',p-direction*.055,direction*.023,up*.012,'chrome',.115)
    word(CHROME,'BITURBO',p+direction*.03,direction*.054,up*.009,'chrome',.115)

def mirror(side):
    # Swan-neck stalk is attached below the window belt. The housing has a
    # swept nose, a black gasket, an inset reflective plate and a separate LED.
    foot=flank(side,-.566,.88,.004)
    rows=[ellipse(p,a*Y,b*X,12,.72) for p,a,b in [
        (foot-Z*.028,.065,.021),(foot,.069,.024),(V((side*.896,-.566,.927)),.053,.024),
        (V((side*.926,-.548,.966)),.046,.022),(V((side*.944,-.536,.988)),.038,.032)]]
    surface(BLACK,rows,'piano',closed=True,caps=True,flip=True)
    def point(angle,d,k):
        u,v=signedpow(cos(angle),.73),signedpow(sin(angle),.78)
        return V((side*(.958+.102*k*u),-.494+d+.027*k*u,1.007+.060*k*v+.01*k*u))
    rings=[[point(a,d,k) for a in cycle(24)] for d,k in
           ((-.102,.09),(-.094,.43),(-.071,.76),(-.035,.957),(.003,1),(.018,.98),(.024,.917),(.019,.836))]
    surface(BLACK,rings,['piano','piano','piano','piano','piano','seal','piano'],
            closed=True,flip=side>0)
    polygon(BLACK,rings[0],'piano',-Y)
    polygon(CHROME,rings[-1],'reflect',Y)
    # Bury both ends of the repeater under the curved housing. The near
    # end would otherwise stick out past the shell from the driver's seat.
    strip=[V((side*(.958+.102*u),-.495+d+.027*u,1.003+.01*u)) for u,d in
           ((-.687,-.058),(-.435,-.094),(-.09,-.102),(.09,-.102),(.43,-.094),(.76,-.071),(.852,-.055),(.90,-.026))]
    pipe(BLACK,strip,.006,'carbon',6)
    pipe(LEFT if side>0 else RIGHT,[p-Y*.004 for p in strip],.004,None,5)

def closures():
    for side in (-1,1):
        door_gaps(side)
        handle(side,.118,.819)
        handle(side,1.006,.85)
        wing_vent(side)
        mirror(side)

# --- Nappa cabin ------------------------------------------------------------
def sport_seat(side,rear):
    """Bolstered bucket with a continuous shell and a separately trimmed insert."""
    x=side*(.393 if rear else .397)
    y=.877 if rear else .048
    z=.413 if rear else .366
    scale=.889 if rear else 1
    def pt(a,b,c):
        return V((x+a*scale,y+b*scale,z+c*scale))
    pad(CAB,pt(0,0,-.054),(X*.223*scale,Y*.262*scale,Z*.079),'leather',8)
    pad(CAB,pt(0,-.026,.019),(X*.151*scale,Y*.206*scale,Z*.047),'cognac',8)
    for s in (-1,1):
        pad(CAB,pt(.183*s,-.002,.039),(X*.052*scale,Y*.224*scale,Z*.068),'leather',10,.71)
    # Upright sections give lumbar roll, shoulder wings and a tapered neck.
    sections=[(.005,.181,.184,.091),(.129,.178,.205,.082),(.253,.202,.207,.074),
              (.391,.24,.207,.069),(.498,.263,.228,.066),(.547,.272,.219,.062),
              (.592,.278,.169,.059),(.624,.28,.113,.058)]
    rows=[ellipse(pt(0,c,hh),X*scale*w,Y*scale*depth,10 if rear else 16,.55) for hh,c,w,depth in sections]
    surface(CAB,rows,'leather',closed=True,caps=True)
    def front(h,c,w,depth,u):
        return pt(w*u*.636,c-depth-.009+.016*u*u,h)
    surface(CAB,[[front(*section,u) for u in (-1,-.75,-.4,0,.4,.75,1)] for section in sections[:-1]],
            'cognac',normal=-Y)
    for s in (-1,1):
        rows=[ellipse(pt(s*w*.777,c-depth*.824,h),X*w*.244*scale,Y*(.056+.016*bell(h,.21,.06))*scale,8,.76)
              for h,c,w,depth in sections[:7]]
        surface(CAB,rows,'leather',closed=True,caps=True)
        pipe(CAB,[row[6]+X*s*.003 for row in rows],.002,'stitch',4)
    # Upper harness insert and separate padded head restraint.
    if not rear:
        pad(CAB,pt(0,.23,.539),(X*.110*scale,Y*.042*scale,Z*.037*scale),'alloy',10)
        pad(CAB,pt(0,.214,.538),(X*.083*scale,Y*.037*scale,Z*.022*scale),'void',10)
    pad(CAB,pt(0,.293,.722),(X*.132*scale,Y*.084*scale,Z*.127*scale),'leather',14,.63)
    pad(CAB,pt(0,.255,.722),(X*.118*scale,Y*.059*scale,Z*.107*scale),'cognac',12,.71)
    if not rear:
        word(CAB,'AMG',pt(0,.194,.742),X*.052,Z*.009,'stitch',stripes=True)
        for s in (-1,1):
            pipe(CAB,[pt(s*.214,.065,.06),pt(s*.218,.173,.31),pt(s*.244,.223,.518)],.004,'alloy',4)

def flat_wheel():
    """All moving parts are authored around the local hub, facing the driver."""
    n=STEERING
    # Local +Z in glTF points towards the driver. A positive signed road-wheel
    # angle then turns the top marker driver-left in VehicleLoader.ts.
    a,b,front=-X,-Z,-Y
    # Flatten the lower chord with tangent blends. The rim swells at the thumb rests.
    arc=sorted(cycle(52)+[pi*.5+delta for delta in (-.061,.061)])
    rim=[]
    for t in arc:
        x,y=cos(t),sin(t)
        flat=(y-.816+sqrt((y+.816)**2+.003))*.5
        rim.append(a*(.175*x)+b*(.175*flat))
    ring=PARTS[n]
    sections=[]
    profile=[0,.09]+cycle(10)[1:]
    for i,(p,t) in enumerate(zip(rim,arc)):
        tangent=(rim[(i+1)%len(rim)]-rim[i-1]).normalized()
        inward=front.cross(tangent)
        grip=bell(sin(t),.11,.38)
        sections.append(ring.add([p+inward*((.017+.006*grip)*cos(u)+.002*grip)
                                  +front*(.019+.003*grip)*sin(u) for u in profile]))
    for i,row in enumerate(sections):
        nxt=sections[(i+1)%len(sections)]
        for j in range(len(profile)):
            k=(j+1)%len(profile)
            mat='accent' if j==0 or abs(arc[i]-pi/2+.03)<.04 else 'leather'
            ring.face((row[j],row[k],nxt[k],nxt[j]),mat,True)
    # Airbag cover, polished centre medallion and folded three-pointed star.
    barrel(n,O,front,[(-.072,.034),(-.042,.049),(-.012,.065),(.022,.064),
                      (.032,.057),(.037,.044),(.038,.035)],'leather',28,True)
    barrel(n,O,front,[(.030,.058),(.032,.057)],'alloy',28)
    star(n,front*.039,front,b,.034,1,'chrome',True)
    for s in (-1,1):
        # Forged arms and inset capacitive controls follow the shape of the grips.
        spoke=[ellipse(a*x*s+b*h+front*d,b*w,front*r,8,.48)
               for x,h,d,w,r in ((.034,.003,.006,.038,.013),(.073,.003,.008,.035,.013),
                                 (.134,.014,.005,.026,.013),(.169,.018,-.001,.034,.012))]
        surface(n,spoke,'alloy',closed=True,flip=s>0)
        center=a*.106*s+b*.009+front*.021
        pad(n,center,(a*.043,b*.021,front*.004),'piano',10,.37)
        pad(n,center-a*s*.020+front*.004,(a*.013,b*.013,front*.002),'carbon',8,.43)
        for k in (-1,1):
            p=center+a*s*.017+front*.005+b*k*.009
            pipe(n,[p-a*.007,p+a*.007],.001,'stitch',4)
        barrel(n,center+a*s*.030+front*.004,b,[(-.012,.004),(.012,.004)],'alloy',8,True)
        # Shift paddles are mounted to the wheel and rotate with it.
        paddle=[ellipse(a*s*x+b*h-front*d,a*w,front*.005,8,.45)
                for x,h,d,w in ((.082,-.038,.048,.012),(.105,-.010,.047,.017),
                                (.113,.054,.044,.018),(.101,.082,.039,.014),(.099,.086,.039,.011))]
        surface(n,paddle,'alloy',closed=True,caps=True,flip=True)
        mark=a*s*.103+b*.072-front*.032
        pipe(n,[mark-a*.006,mark+a*.006],.0012,'seal',4)
        if s>0:
            pipe(n,[mark-b*.006,mark+b*.006],.0012,'seal',4)
        # Split lower spoke and two round AMG drive selectors.
        rails=[ellipse(a*s*x-b*h+front*d,a*w,front*.007,8,.54)
               for x,h,d,w in ((.030,.037,.012,.017),(.031,.080,.002,.010),
                               (.042,.121,.001,.009),(.054,.144,.002,.010))]
        surface(n,rails,'alloy',closed=True)
        selector=a*s*.096-b*.046+front*.003
        barrel(n,selector,front,[(-.018,.021),(.005,.021),(.010,.018),(.011,.015)],
               ['carbon','alloy','chrome'],16)
        disc(n,selector+front*.010,front,.016,'piano',16)
        if s>0:
            word(n,'S',selector+front*.011,a*.005,b*.008,'accent')
        else:
            for d in (-.005,0,.005):
                line=selector+front*.011+b*d
                pipe(n,[line-a*.007,line+a*.007],.0009,'ice',4)
    pad(n,-b*.120+front*.010,(a*.044,b*.012,front*.004),'piano',10,.42)
    word(n,'AMG',-b*.120+front*.0145,a*.031,b*.005,'alloy',stripes=True)
    # Fixed shaft and stalks sit behind the joint and never follow the rim.
    shaft=Y*cos(RAKE)+Z*sin(RAKE)
    barrel(CAB,HUB,shaft,[(-.265,.062),(-.141,.055),(-.088,.044),(-.058,.036)],'seal',16,True)
    for s in (-1,1):
        stalk=V(HUB)-shaft*.119
        pipe(CAB,[stalk,stalk+X*s*.113+Z*.018,stalk+X*s*.158+Z*.027],
             [.01,.012,.015],'leather',7)

def cockpit_graphics():
    """Draw an antialiased emissive atlas in memory. No fonts or sidecar files."""
    w,h=2048,352
    yy,xx=np.mgrid[:h,:w].astype(np.float32)
    white=(227,244,255)
    cyan=(82,198,255)
    blue=(27,104,172)
    red=(255,55,43)
    canvas=np.zeros((h,w,3),np.float32)
    canvas[:]=(4,10,19)
    canvas+=np.exp(-((yy-190)/116)**2)[:,:,None]*(5,16,27)

    def line(p,q,width,color):
        x,y=p
        dx,dy=q[0]-x,q[1]-y
        pad=width*.5+1
        left,right=max(0,int(min(x,q[0])-pad)),min(w,int(max(x,q[0])+pad+1))
        top,bottom=max(0,int(min(y,q[1])-pad)),min(h,int(max(y,q[1])+pad+1))
        area=np.s_[top:bottom,left:right]
        u,v=xx[area]-x,yy[area]-y
        t=np.clip((u*dx+v*dy)/max(dx*dx+dy*dy,.00001),0,1)
        alpha=np.clip(pad-.5-np.hypot(u-dx*t,v-dy*t),0,1)[:,:,None]
        canvas[area]+=(color-canvas[area])*alpha

    def stroke(points,width,color):
        for a,b in zip(points,points[1:]):
            line(a,b,width,color)

    def label(text,x,y,size,color=white):
        # Round-ended strokes in a 4 by 6 grid keep the tiny scale labels legible.
        letters={'0':'103041453616050110','1':'012026 0646','2':'0110304142230646',
                 '3':'003041423323 3344453606','4':'3036 300444','5':'4000033344453606',
                 '6':'40100105163645443303','7':'004016','8':'13020110304142331304051636454433',
                 '9':'164543130201103041453616','A':'060210304246 0343','M':'0600234046',
                 'G':'4010010516464323','S':'40100102133344453606','V':'0002264240',
                 '+':'0343 2125','X':'0046 4006','K':'0006 400346','/':'0640',
                 'H':'0006 4046 0343','T':'0040 2026','B':'06003041423303133344453606',
                 'I':'2026','U':'000515354540','R':'06003041423303 2346','O':'103041453616050110',
                 'P':'06003041423303','E':'40000646 0333','N':'06004640'}
        for i,ch in enumerate(text):
            for segment in letters.get(ch,'').split():
                points=[(x+(i-(len(text)-1)/2)*size+(int(a)-2)*size*.112,
                         y+(int(b)-3)*size/6) for a,b in zip(segment[::2],segment[1::2])]
                stroke(points,size*.12,color)

    def logo(x,y,s):
        for j in range(5):
            dx=x+s*(j*.26-2.36)
            line((dx-.11*s,y+.46*s),(dx+.11*s,y-.46*s),s*(.064+.03*j),white)
        label('AMG',x+.60*s,y,s,white)

    def gauge(x,rpm):
        y=174
        roi=np.s_[:,x-172:x+172]
        u,v=xx[roi]-x,yy[roi]-y
        rad=np.hypot(u,v)
        theta=(np.arctan2(v,u)-radians(135))%TAU
        active=theta<1.5*pi
        canvas[roi]*=(1-.74*np.exp(-(rad/128)**6))[:,:,None]
        for radius,spread,tint in ((151,3,(68,123,166)),(139,14,(9,43,74)),
                                   (133,2,(16,107,173)),(79,3,(12,42,71)),(16,4,(39,68,92))):
            canvas[roi]+=np.exp(-((rad-radius)/spread)**2)[:,:,None]*tint
        for i in range(81):
            t=i/80
            a=radians(135+270*t)
            def point(r):
                return (x+r*cos(a),y+r*sin(a))
            color=red if rpm and t>=.81 else (white if i%5==0 else cyan)
            line(point(144 if i%5 else 148),point(124 if i%5 else 114),2 if i%5 else 5,color)
            if i%10==0:
                label(str(i//10*(1 if rpm else 40)),*point(94),15,color)
        if rpm:
            band=(rad>135)&(rad<148)&(theta>1.5*pi*.81)&active
            canvas[roi][band]=red
        needle=radians(163 if rpm else 135)
        tip=(x+122*cos(needle),y+122*sin(needle))
        line((x,y),tip,7,red)
        line((x,y),tip,2,(255,180,107))
        canvas[roi][rad<13]=(45,73,101)
        canvas[roi][rad<9]=(7,17,30)
        label('X1000' if rpm else 'KM/H',x,y+94,16,white)
        line((x-43,y+124),(x+43,y+124),3,red if rpm else cyan)
    gauge(283,False)
    gauge(741,True)
    logo(512,94,30)
    label('S+',512,195,40,red)
    for i in range(9):
        x=445+i*16
        line((x,255),(x+5,242),7,blue if i>2 else white)

    # Passenger-side performance screen. The outline follows the X290 roofline.
    center=1536
    def car(y,z):
        return (center+145*y,280-145*z)
    for depth in range(7):
        y=272+depth*8
        line((1086,y),(1986,y),1,(16,46,72))
    for i in range(-7,8):
        line((center+57*i,265),(center+68*i,336),1,(16,48,73))
    outline=[(-2.49,.29),(-2.49,.59),(-2.35,.75),(-2.04,.825),(-1.55,.875),(-1.10,.918)]
    outline+=[(y+bend(y),center_z(y)) for y in space(A,C,45)]
    outline+=[(2.28,.96),(2.46,.84),(2.49,.55),(2.39,.20),(1.94,.165)]
    for width,tint in ((12,(16,61,102)),(5,cyan)):
        stroke([car(y,z) for y,z in outline],width,tint)
    stroke([car(y,z) for y,z in [(-2.49,.29),(-2.45,.16),(-1.915,.14)]],4,cyan)
    stroke([car(y,z) for y,z in [(-2.35,.70),(-1.43,.805),(-.46,.81),(.77,.845),(2.42,.79)]],3,blue)
    stroke([car(y,z) for y,z in [(-.83,.916),(.17,.946),(1.59,1.022)]],3,cyan)
    stroke([car(y,top_z(y)-.034) for y in space(-.708,1.595,32)],3,white)
    line(car(.25,.955),car(.28,1.33),5,blue)
    line(car(-1.06,.145),car(1.06,.145),4,cyan)
    line(car(-2.39,.635),car(-2.07,.67),6,white)
    line(car(2.03,.73),car(2.42,.74),6,red)
    for axle in (-1.475,1.475):
        x,y=car(axle,.355)
        for r,width,tint in ((58,3,blue),(48,4,cyan),(35,3,white),(24,3,red)):
            stroke([(x+r*cos(t),y+r*sin(t)) for t in space(0,TAU,48)],width,tint)
        for t in cycle(10):
            line((x,y),(x+33*cos(t),y+33*sin(t)),2,blue)
    logo(1206,54,32)
    label('V8 BITURBO',1826,54,21)
    line((1082,309),(1396,309),3,blue)
    line((1676,309),(1990,309),3,blue)
    label('GT 63 S',1536,309,24,white)

    # The byte image uses sRGB storage. Embed one PNG for both screen halves.
    pixels=np.ones((h,w,4),np.float32)
    pixels[:,:,:3]=np.clip(canvas[::-1]/255.,0,1)
    image=bpy.data.images.new('AMG instruments',width=w,height=h,alpha=False)
    image.pixels.foreach_set(pixels.ravel())
    image.pack()
    tree=MATS['screen'].node_tree
    texture=tree.nodes.new('ShaderNodeTexImage')
    texture.image=image
    tree.links.new(texture.outputs['Color'],tree.nodes['Principled BSDF'].inputs['Emission Color'])

def turbine(x):
    """Recessed turbine vent, diamond-cut rim and swept radial vanes."""
    outer=abs(x)>.55
    pt=V((x,-.514-.048*(abs(x)/.73)**4,.738+.03*(abs(x)/.73)**2))
    axis=V((-.13*x,1,.23)).normalized()
    a,b=plane_axes(axis)
    count=18 if outer else 24
    barrel(CAB,pt,axis,[(-.059,.049),(.004,.049),(.010,.046),(.011,.042),
                        (.007,.039),(-.006,.034)],['seal','alloy','chrome','alloy','piano'],count)
    disc(CAB,pt-axis*.005,axis,.035,'void',count)
    for angle in cycle(9):
        def spoke(r,t,h):
            return pt+(a*cos(angle+t)+b*sin(angle+t))*r+axis*h
        rows=[[spoke(r,t-.056,d-.003),spoke(r,t,d),spoke(r,t+.075,d-.004)]
              for r,t,d in ((.009,0,.009),(.022,.19,.006),(.037,.23,.004))]
        surface(CAB,rows,'alloy',normal=axis)
    barrel(CAB,pt,axis,[(.0,.012),(.011,.012),(.014,.009)],['carbon','chrome'],12)
    disc(CAB,pt+axis*.014,axis,.009,'carbon',12)

def instruments():
    cockpit_graphics()
    # Cross-car sculpted leather brow, undercut fascia and soft knee bolster.
    def bridge(x,y,z):
        f=(abs(x)/.77)**4
        return V((x,y-.052*f,.715+(z-.715)*(1-.16*f)+.037*f))
    span=space(-.766,.766,24)
    section=[(-.915,.882),(-.840,.9),(-.762,.904),(-.665,.884),(-.634,.856),
             (-.627,.815),(-.562,.807),(-.537,.796),(-.531,.783),(-.548,.703),
             (-.535,.684),(-.522,.675),(-.517,.668),(-.519,.653),(-.554,.626),
             (-.588,.559),(-.707,.526),(-.862,.468)]
    surface(CAB,[[bridge(x,y,z) for x in span] for y,z in section],
            ['leather']*6+['alloy','piano','carbon','carbon','piano','alloy','piano']+['leather']*4,normal=Y)
    # Join the windscreen seal to the leather top without showing blue paint inside.
    for side in (-1,1):
        surface(CAB,[[roof(side,A,u) for u in space(0,1,12)],
                     [bridge(x*side,-.83,.898) for x in space(0,.766,12)]],'seal',normal=Z)
        polygon(CAB,[roof(side,A,1),bridge(side*.766,-.83,.898),
                     V((side*.741,-.714,.877)),V((side*.807,-.703,.91))],'leather',Z)
        # Close the kick panels up to the front bulkhead and the ends of the dash.
        surface(CAB,[[V((side*x,y,z)) for x,z in ((.777,.899),(.75,.847),(.727,.53),
                      (.706,.32),(.667,.246))] for y in (-.744,-.819,-.922)],'leather',normal=-X*side)
        surface(CAB,[[V((side*x,y,z)) for x in (0,.43,.58,.707,.755)]
                     for y,z in ((-.865,.496),(-.823,.392),(-.761,.285),(-.608,.251))],
                'void',normal=Y)
    pipe(CAB,[bridge(x,-.515,.66) for x in span],.0026,'ice',4)
    pipe(CAB,[bridge(x,-.531,.619) for x in span],.00125,'stitch',4)
    for x in (-.66,-.176,-.07,.036,.142,.66):
        turbine(x)
    # Continuous glass mounting, fine metal perimeter and two inset display areas.
    axis=V((0,1,.202)).normalized()
    u=-X
    v=axis.cross(u)
    origin=V((.206,-.608,.871))
    def panel(w,h,d):
        return ellipse(origin+axis*d,u*w,v*h,28,.197)
    surface(CAB,[panel(.377,.072,-.025),panel(.387,.078,.006),panel(.386,.077,.017),
                 panel(.382,.074,.020),panel(.375,.071,.0205)],['leather','alloy','piano','piano'],
            closed=True,caps=True)
    # Short visor above the instrument binnacle. It feathers into the cowl at the ends.
    hood=[]
    for t in space(-1,1,14):
        edge=abs(t)**5
        x=.393+.233*t
        hood.append([V((x,y-.077*edge,z-.068*edge)) for y,z in
                     ((-.82,.898),(-.708,.961),(-.622,.973),(-.558,.964),(-.551,.957),(-.569,.951),(-.67,.941))])
    surface(CAB,hood,'leather',normal=Z)
    pipe(CAB,[p[3]+Z*.001 for p in hood],.001,'stitch',4)
    batch=PARTS[CAB]
    for i in (0,1):
        center=origin+u*.191*(2*i-1)+axis*.0215
        corners=[(-1,-1),(1,-1),(1,1),(-1,1)]
        ids=batch.add([center+u*(.177*h)+v*(.061*k) for h,k in corners])
        batch.face(ids,'screen')
        for idx,(h,k) in zip(ids,corners):
            batch.uv[idx]=((i+.5+.5*h)*.5,.5+.5*k)
    # Lower console fascia turns down into the transmission tunnel.
    cross=[(-1,-.063),(-.95,-.014),(-.868,0),(-.815,.003),(-.78,0),
           (.78,0),(.815,.003),(.868,0),(.95,-.014),(1,-.063)]
    fascia=[[V((x*w,y+dy,z)) for x,dy in cross] for w,y,z in
            ((.177,-.527,.66),(.172,-.506,.64),(.164,-.49,.619),
             (.151,-.452,.584),(.145,-.431,.562),(.143,-.397,.55),(.141,-.33,.539))]
    surface(CAB,fascia,['leather','piano','carbon','piano','piano','leather'],normal=Y)
    for k in (2,-3):
        pipe(CAB,[row[k] for row in fascia],.004,'alloy',5)
    for i in range(-3,4):
        pad(CAB,(i*.033,-.460,.603),(X*.014,(Y+Z)*.006,(Z-Y)*.007),'alloy',8,.44)
    pipe(CAB,[(0,-.465,.639),(.008,-.456,.628),(-.008,-.456,.628)],.0014,'accent',4,True)
    flat_wheel()

def cabin():
    for side in (-1,1):
        for rear in (False,True):
            sport_seat(side,rear)
    instruments()
    block(CAB,(0,.373,.236),(X*.73,Y*1.235,Z*.027),'leather')
    pad(CAB,(0,1.564,.867),(X*.764,Y*.378,Z*.048),'leather',12)
    block(CAB,(0,1.402,.584),(X*.713,Y*.055,Z*.276),'leather')
    pad(CAB,(0,.311,.356),(X*.145,Y*.908,Z*.147),'leather',12)
    pad(CAB,(0,-.197,.504),(X*.136,Y*.272,Z*.042),'alloy',12)
    pad(CAB,(0,-.19,.524),(X*.117,Y*.257,Z*.032),'piano',12)
    pad(CAB,(0,-.161,.559),(X*.062,Y*.084,Z*.016),'carbon',10)
    pad(CAB,(0,.279,.512),(X*.14,Y*.22,Z*.059),'leather',12)
    for side in (-1,1):
        for k in range(4):
            block(CAB,(.092*side,-.339+.081*k,.555),(X*.017,Y*.029,Z*.005),'alloy')
        pad(CAB,(.687*side,.174,.653),(X*.052,Y*.399,Z*.043),'cognac',10)
        # Brushed belt rail, armrest, recessed door pull and corner tweeter.
        rail=[]
        for y in space(-.63,.24,10):
            z=.833-.102*(y+.14)**2
            rail.append([V((side*x,y,z+h)) for x,h in
                         ((.782,.052),(.744,.04),(.735,.031),(.729,.008),(.728,-.012),
                          (.731,-.022),(.743,-.038),(.753,-.098))])
        surface(CAB,list(zip(*rail)),['leather','alloy','carbon','carbon','piano','cognac','leather'],
                normal=-side*X)
        pipe(CAB,[row[4] for row in rail],.0027,'ice',4)
        pipe(CAB,[row[1] for row in rail],.0013,'stitch',4)
        pipe(CAB,[V((side*.728,y,.812-.056*(y-.11)**2)) for y in space(.26,1.175,8)],.0027,'ice',4)
        pad(CAB,(side*.732,-.333,.845),(Y*.088,Z*.027,-side*X*.009),'piano',10)
        pipe(CAB,[(side*x,y,z) for x,y,z in ((.734,-.406,.842),(.716,-.386,.84),
             (.714,-.337,.84),(.719,-.279,.857),(.733,-.267,.859))],.006,'alloy',6)
        speaker=V((side*.75,-.566,.885))
        axis=(-X*side+Y*.26+Z*.35).normalized()
        barrel(CAB,speaker,axis,[(-.015,.036),(.006,.035),(.008,.029)],'alloy',16)
        disc(CAB,speaker+axis*.007,axis,.03,'carbon',16)
        barrel(CAB,speaker,axis,[(.008,.019),(.009,.017)],'alloy',16)
    # Interior rear view mirror fixed to the header.
    center=V((.008,-.336,1.222))
    normal=(Y+X*.32-Z*.07).normalized()
    lateral=Z.cross(normal)
    vertical=normal.cross(lateral)
    # Follow the inside of the windscreen up to the headliner.
    housing=[]
    for y,w,h in ((-.168,.034,.011),(-.147,.049,.032),(-.113,.056,.042),
                  (-.079,.06,.045),(-.041,.063,.046),(.01,.068,.046)):
        root=roof(1,y,0)
        housing.append([root+X*(u*w)-Z*(.005+h*v) for u,v in
                        ((-1,0),(-.96,.65),(-.68,1),(.68,1),(.96,.65),(1,0))])
    surface(CAB,housing,'leather',closed=True,caps=True,flip=True)
    shoe=roof(1,-.134,0)-Z*.032
    pipe(CAB,[shoe,shoe-Y*.05-Z*.028,center+vertical*.04-normal*.011,
              center+vertical*.018-normal*.011],.013,'seal',8)
    pad(CAB,center,(lateral*.126,vertical*.036,normal*.020),'piano',20,.36)
    polygon(CAB,ellipse(center+normal*.0202,lateral*.119,vertical*.029,20,.36),'reflect',normal)

# --- Mesh assembly and validation -------------------------------------------
def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.unit_settings.system='METRIC'
    scene.unit_settings.scale_length=1.0
    MATS.clear()
    PARTS.clear()
    NODES.clear()
    palette()
    root=empty('CarRoot')
    for name in FIXED:
        PARTS[name]=Batch(name)
    for corner,position in AXLES.items():
        empty('WheelPivot_'+corner,root,position)
        for prefix in ('WheelSpin_','Caliper_'):
            name=prefix+corner
            PARTS[name]=Batch(name)
    for create in (underbody,panels,greenhouse,wheels,front,rear,closures,cabin):
        before=sum(len(f)-2 for batch in PARTS.values() for f in batch.faces)
        create()
        count=sum(len(f)-2 for batch in PARTS.values() for f in batch.faces)
        print(f'{create.__name__:20s} {count-before:6d} triangles  |  running total {count}',flush=True)
    total=0
    for name,batch in PARTS.items():
        if not batch.faces:
            continue
        parent=NODES['WheelPivot_'+name[-2:]] if name.startswith(('WheelSpin_','Caliper_')) else root
        total+=batch.create(parent,{AERO:HINGE,STEERING:HUB}.get(name,O))
        if name==STEERING:
            # Bake the rake and facing into the rest orientation, leaving
            # the glTF local Z axis free for the signed steering rotation.
            bpy.data.objects[name].rotation_euler.x=RAKE-pi
    bpy.context.view_layer.update()
    return total


def gltf_axes(point):
    return V((point[0],point[2],-point[1]))

def bbox(objects):
    minimum=V((1.e9,1.e9,1.e9))
    maximum=-minimum
    for ob in objects:
        if ob.type!='MESH':
            continue
        mat=ob.matrix_world
        for v in ob.data.vertices:
            p=gltf_axes(mat@v.co)
            for i in range(3):
                minimum[i]=min(minimum[i],p[i])
                maximum[i]=max(maximum[i],p[i])
    return minimum,maximum

def mesh_tree(ob,include=lambda f: True):
    from mathutils.bvhtree import BVHTree
    vertices=[ob.matrix_world@v.co for v in ob.data.vertices]
    faces=[f.vertices[:] for f in ob.data.loop_triangles if include(f)]
    return BVHTree.FromPolygons(vertices,faces,all_triangles=True)

def verify_wing(objects):
    """Reject exposed hardware and check the slider feet against the actual lid."""
    from mathutils import Matrix
    wing=objects[AERO]
    def painted(face):
        return wing.data.materials[face.material_index].name=='Mat_BodyPaint'
    top=mesh_tree(wing,lambda f: painted(f) and f.normal.z>.5)
    assert top.ray_cast((.452,2.18,1.3),-Z)[0] is not None
    assert not top.overlap(mesh_tree(wing,lambda f: not painted(f))), 'Exposed spoiler bracket'
    assert not top.overlap(mesh_tree(objects[BLACK])), 'Exposed spoiler guide'

    lid=mesh_tree(objects[PAINT])
    feet={v.co.to_tuple() for v in wing.data.vertices if v.co.z<-.24}
    assert len(feet)==4*8, 'Expected four octagonal slider feet'
    for lift,pitch in ((0,0),(.103,.157),(.103,.157+.43)):
        # VehicleLoader.ts uses a local X rotation and a vertical translation.
        rot=Matrix.Rotation(pitch,3,'X')
        depths=[]
        for vertex in feet:
            p=wing.matrix_world@(rot@V(vertex))+Z*lift
            point=lid.ray_cast(p+Z*.5,-Z,.5)[0]
            assert point is not None,'Spoiler foot outside the trunk'
            depths.append(point.z-p.z)
        assert min(depths)>.02, (lift,pitch,min(depths))
        print(f'  Spoiler {lift:.3f} m / {pitch:.3f} rad: min engagement {min(depths)*1000:.2f} mm')

def verify_scene(label):
    scene=bpy.context.scene
    bpy.context.view_layer.update()
    objects=scene.objects
    lo,hi=bbox(objects)
    fmt=lambda p:tuple(round(x,7) for x in p)
    print(label,'glTF bounds',fmt(lo),fmt(hi),flush=True)
    assert (lo-V((-1.06,0,-2.525))).length<.000075,lo
    assert (hi-V((1.06,1.44,2.525))).length<.000075,hi
    assert abs(lo.y)<.000001 and abs(hi.x+lo.x)<.00001
    shell=bbox([objects[PAINT]])
    assert abs((shell[1]-shell[0]).x-1.95)<.00003,shell
    assert objects['CarRoot'].parent is None
    assert objects['CarRoot'].location.length<.000001
    for name in FIXED:
        assert objects[name].parent==objects['CarRoot'],name
    assert (objects[AERO].location-V(HINGE)).length<.000001
    verify_wing(objects)
    assert not mesh_tree(objects[CAB]).overlap(mesh_tree(objects[WIN])), 'Cabin intersects glazing'
    wheel=objects[STEERING]
    assert (wheel.matrix_world.translation-V(HUB)).length<.000001
    axis=gltf_axes(wheel.matrix_world.to_3x3()@(-Y))
    assert (axis-V((0,sin(RAKE),-cos(RAKE)))).length<.000001
    print('  SteeringWheel hub',fmt(gltf_axes(wheel.location)),'local +Z in car space',fmt(axis))
    for corner,point in AXLES.items():
        pivot=objects['WheelPivot_'+corner]
        spin=objects['WheelSpin_'+corner]
        caliper=objects['Caliper_'+corner]
        assert (pivot.matrix_world.translation-V(point)).length<.000001
        assert pivot.parent==objects['CarRoot'] and spin.parent==pivot and caliper.parent==pivot
        assert spin.location.length<.000001 and caliper.location.length<.000001
        wlo,whi=bbox([spin])
        assert abs(wlo.y)<.000001 and abs(whi.y-.71)<.000012,(corner,wlo,whi)
        assert abs((whi.z-wlo.z)-.71)<.000012
        assert abs(.5*(whi.z+wlo.z)+point[1])<.000012
        assert any(m.name=='Mat_Caliper' for m in caliper.data.materials)
        assert any(m.name=='Mat_Rim' for m in spin.data.materials)
        # Verify both steering inheritance and independence from axle spin.
        pivot.rotation_mode=spin.rotation_mode='XYZ'
        pivot.rotation_euler.z=.21
        bpy.context.view_layer.update()
        before=caliper.matrix_world.copy()
        spin.rotation_euler.x=1.78
        bpy.context.view_layer.update()
        assert before==caliper.matrix_world
        assert (spin.matrix_world.to_3x3()@Z-before.to_3x3()@Z).length>1
        spin.rotation_euler.x=pivot.rotation_euler.z=0
        print(' ',corner,'axle',fmt(gltf_axes(point)),'ground',round(wlo.y,8),'fixed caliper OK')
    bpy.context.view_layer.update()
    assert abs(objects['WheelPivot_FL'].location.y-objects['WheelPivot_RL'].location.y+2.95)<.000001
    tris=sum(len(obj.data.loop_triangles) for obj in objects if obj.type=='MESH')
    assert 45000<=tris<=85000,tris
    return tris

def inspect_glb():
    """Check the actual binary container, all primitive counts and all node names."""
    blob=OUTPUT.read_bytes()
    magic,version,size,chunk_size,chunk_type=struct.unpack_from('<4sIII4s',blob)
    assert (magic,version,size,chunk_type)==(b'glTF',2,len(blob),b'JSON')
    assert size<4_000_000,size
    gltf=json.loads(blob[20:20+chunk_size])
    ext='KHR_draco_mesh_compression'
    assert ext in gltf['extensionsRequired']
    expected={'CarRoot',*FIXED}
    for c in AXLES:
        expected.update({'WheelPivot_'+c,'WheelSpin_'+c,'Caliper_'+c})
    names=[node['name'] for node in gltf['nodes']]
    assert len(names)==len(expected) and set(names)==expected, names
    assert gltf['scenes'][gltf.get('scene',0)]['nodes']==[names.index('CarRoot')]
    for c,position in AXLES.items():
        node=gltf['nodes'][names.index('WheelPivot_'+c)]
        assert (V(node['translation'])-gltf_axes(position)).length<.000001
        assert {names[i] for i in node['children']}=={'WheelSpin_'+c,'Caliper_'+c}
    primitives=[p for mesh in gltf['meshes'] for p in mesh['primitives']]
    triangles=0
    for p in primitives:
        assert p.get('mode',4)==4
        assert 'NORMAL' in p['attributes']
        assert ext in p['extensions']
        assert p['extensions'][ext]['bufferView']<len(gltf['bufferViews'])
        triangles+=gltf['accessors'][p['indices']]['count']//3
    materials={m['name']:m for m in gltf['materials']}
    for k in ('paint','rim','red','window','main','drl','tail','brake','left','right','reverse'):
        assert MATS[k].name in materials,MATS[k].name
    assert 'KHR_materials_clearcoat' in materials['Mat_BodyPaint']['extensions']
    display=materials['Mat_Widescreen']['emissiveTexture']['index']
    atlas=gltf['images'][gltf['textures'][display]['source']]
    assert 'bufferView' in atlas and atlas['mimeType']=='image/png'
    screens=[p for p in primitives if gltf['materials'][p['material']]['name']=='Mat_Widescreen']
    assert len(screens)==1 and 'TEXCOORD_0' in screens[0]['attributes']
    glass=materials['Mat_Glass']
    assert glass['alphaMode']=='BLEND'
    assert abs(glass['pbrMetallicRoughness']['baseColorFactor'][3]-.45)<.00001
    print(f'{len(names)} nodes, {len(materials)} materials, {len(primitives)} Draco primitives, {triangles:,} triangles, {size:,} bytes')
    return triangles

def export():
    total=build()
    assert total==verify_scene('Source')
    OUTPUT.parent.mkdir(exist_ok=True,parents=True)
    status=bpy.ops.export_scene.gltf(filepath=str(OUTPUT),export_format='GLB',export_yup=True,
        export_normals=True,export_animations=False,export_cameras=False,export_lights=False,
        export_draco_mesh_compression_enable=True,export_draco_mesh_compression_level=6,
        export_draco_position_quantization=19,export_draco_normal_quantization=13)
    assert 'FINISHED' in status
    count=inspect_glb()
    # Re-import using Blender's native decoder. Bounds are measured over decoded
    # positions, not estimated from the pre-compression accessor metadata.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    status=bpy.ops.import_scene.gltf(filepath=str(OUTPUT),import_shading='NORMALS',merge_vertices=False)
    assert 'FINISHED' in status
    actual=verify_scene('Decoded')
    assert actual==count,(actual,count)
    print(f'PASS | {OUTPUT} | {actual:,} triangles | {OUTPUT.stat().st_size:,} bytes',flush=True)

if __name__=='__main__':
    export()
