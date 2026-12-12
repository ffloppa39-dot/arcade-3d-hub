"""Run with Blender 4.5 --background --factory-startup --python blender/build_space_assets.py
Optional -- export, or -- tug_cockpit ... to render specific plates.
No arguments builds all five GLBs and four inspection plates.

Three.js (local coordinates under TugRoot):
    camera.position.set(0, .70, .145)
    camera.rotation.set(-13 * Math.PI / 180, Math.PI, 0, 'YXZ')
    camera.fov = 60  // vertical, at 16:9
    camera.near = .01
    camera.updateProjectionMatrix()
    // CRT_Display UV origin is upper left in glTF.
    canvasTexture.flipY = false
    canvasTexture.colorSpace = THREE.SRGBColorSpace
    // Use the texture on a MeshBasicMaterial for the live trace.
Engine_L and Engine_R each have multiple primitives. Find Mat_EngineGlow
by traversing their descendants. +X is pilot left when facing +Z.
The gallery uses independent display scales for the environmental models.
"""
import bpy, sys, random, os
from math import *
from mathutils import Vector as V, Matrix
from pathlib import Path
base=Path(__file__).resolve().parent
args=sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
X,Y,Z=map(V,[(1,0,0),(0,1,0),(0,0,1)])
def mat(name,color,metal=0,rough=.4,glow=0):
    m=bpy.data.materials.new('Mat_'+name)
    m.use_nodes=True
    c=tuple((int(color[i:i+2],16)/255)**2.2 for i in (0,2,4))+(1,)
    p=m.node_tree.nodes.get("Principled BSDF").inputs
    p['Base Color'].default_value=c
    p['Metallic'].default_value=metal
    p['Roughness'].default_value=rough
    if glow:
        p['Emission Color'].default_value=c
        p['Emission Strength'].default_value=glow
    return m
white=mat('HullCeramic','e6e3d7',.25)
cream=mat('Bone','bdbbae',.38)
black=mat('Carbon','161a20',.32)
grey=mat('Graphite','39404a',.55)
steel=mat('Titanium','89939e',.78,.29)
silver=mat('Aluminium','d2d1c7',.8,.27)
gold=mat('GoldFoil','f6a739',.83,.32)
red=mat('Vermilion','c4391b',.35)
amber=mat('Lamp','ff8c26',0,.35,5)
cyan=mat('Pilot','6beaff',0,.3,4)
green=mat('DockBeacon','52ffbb',0,.3,6)
hot=mat('EngineGlow','63cfff',.12,.3,4)
dome=mat('CapsuleBeacon','ffaf39',.1,.24,7)
pv=mat('Photovoltaic','203984',.55,.24)
crt=mat('CRT_Screen','47210c',0,.24,.45)
ice=mat('Silicate','a3c6db',.32,.27)
glass=mat('ViewportGlass','284462',.42,.13)
glass.use_backface_culling=True
glass.node_tree.nodes.get('Principled BSDF').inputs['Alpha'].default_value=.32
glass.surface_render_method='BLENDED'
groups={}
pivots={}
def group(name,pivot=(0,0,0)):
    global current,part
    part=name
    current=groups.setdefault(name,[[],[],[],[]])
    pivots[name]=V(pivot)
def mesh(v,f,m,smooth=False):
    vs,fs,ms,ss=current
    n=len(vs)
    vs.extend(map(V,v))
    fs.extend(tuple(n+i for i in face) for face in f)
    ms.extend([m]*len(f))
    ss.extend([smooth]*len(f))
def sweep(rows,m,caps=True,smooth=False,foil=False):
    n=len(rows[0]); k=(len(rows)-1)*n
    f=[]
    for i in range(k):
        j=i-i%n+(i+1)%n
        q=(i,j,j+n,i+n)
        if foil and part in ('FoilMLI','Canister') and (i//n)%2==0:
            q=q[1:]+q[:1]
        f.extend([q[:3],(q[0],q[2],q[3])] if foil else [q])
    if caps: f.extend([tuple(reversed(range(n))),tuple(range(k,k+n))])
    mesh(sum(rows,[]),f,m,smooth)
def frame(axis):
    w=V(axis).normalized()
    u=(Y if abs(w.x)>.9 else X)
    v=w.cross(u).normalized()
    return v.cross(w),v,w
def lathe(o,axis,path,m,n=16,cap=True,noise=0):
    u,v,w=frame(axis)
    # Keep the original random stream for the station and torn solar array.
    detailed=part in ('HullMain','DockRing','Engine_L','Engine_R','Canister','BeaconDome','FoilMLI')
    if not detailed or n<16:
        rows=[[V(o)+w*a+(cos(i*tau/n)*u+sin(i*tau/n)*v)*(r+random.uniform(-noise,noise))
               for i in range(n)] for a,r in path]
        sweep(rows,m,cap,False,noise>0)
        return
    for _ in range(n*len(path)):random.random()
    if noise:
        # Stagger and jitter the folds so there is no visible diagonal grid.
        rng=random.Random(str(tuple(o))+str(path[0]))
        k=round((len(path)-1)*1.5)
        n=round(n*1.55)
        a,r=path[0];step=(path[-1][0]-a)/k
        rows=[]
        for j in range(k+1):
            row=[]
            for i in range(n):
                t=(i+.5*(j%2)+rng.uniform(-.24,.24))*tau/n
                z=a+step*(j+(rng.uniform(-.28,.28) if 0<j<k else 0))
                fold=abs(sin(13*t+.69*j+1.3*sin(5*t-.34*j)))-.64
                dr=noise*(.58*fold+rng.uniform(-.43,.43))
                row.append(V(o)+w*z+(u*cos(t)+v*sin(t))*(r+dr))
            rows.append(row)
        sweep(rows,m,False,False,True)
        return
    n=48 if max(r for a,r in path)>.25 else max(32,n)
    rows=[[V(o)+w*a+(cos(i*tau/n)*u+sin(i*tau/n)*v)*r for i in range(n)] for a,r in path]
    sweep(rows,m,cap,True)
    # Flat caps and radial shoulders split the normals at machined lips.
    flags=current[3]
    start=len(flags)-(len(path)-1)*n-2*cap
    for j in range(len(path)-1):
        if path[j][0]==path[j+1][0]:
            flags[start+j*n:start+(j+1)*n]=[False]*n
    if cap:flags[-2:]=[False,False]
def rod(a,b,r,m,n=8,r2=None):
    d=V(b)-V(a)
    lathe(a,d,[(0,r),(d.length,r if r2 is None else r2)],m,n)
def band(o,w,a,b,r,m,n=24):
    rod(V(o)+w*a,V(o)+w*b,r,m,n)
def ring(o,w,r,t,d,m,n=32):
    lathe(o,w,[(-d/2,r-t),(-d/2,r),(d/2,r),(d/2,r-t),(-d/2,r-t)],m,n,False)
def blanket(o,w,a,b,r,m=gold,n=32,k=9):
    lathe(o,w,[(a+(b-a)*i/k,r) for i in range(k+1)],m,n,False,r*.038)
def plate(o,u,v,width,height,d,m,r=.02,steps=2):
    w=u.cross(v);r=min(r,width*.49,height*.49)
    rows=[]
    for h in [-d/2,d/2]:
        row=[]
        for i in range(4):
            for j in range(steps+1):
                a=(i+j/steps)*pi/2
                row.append(V(o)+w*h+u*((1 if i in (0,3) else -1)*(width/2-r)+r*cos(a))+v*((1 if i<2 else -1)*(height/2-r)+r*sin(a)))
        rows.append(row)
    sweep(rows,m)
def label(s,o,u,v,size,m):
    c=bpy.data.curves.new('Stencil','FONT'); c.body=s;c.align_x='CENTER';c.align_y='CENTER';c.size=size
    ob=bpy.data.objects.new('Stencil',c);scene.collection.objects.link(ob)
    bpy.context.view_layer.update()
    me=ob.to_mesh()
    mesh([V(o)+u*p.co.x+v*p.co.y for p in me.vertices],[tuple(p.vertices) for p in me.polygons],m)
    ob.to_mesh_clear();bpy.data.objects.remove(ob,do_unlink=True)
def finish(rootname,file):
    root=bpy.data.objects.new(rootname,None);scene.collection.objects.link(root)
    for name,(verts,faces,mats,smooth) in groups.items():
        me=bpy.data.meshes.new(name)
        me.from_pydata([p-pivots[name] for p in verts],[],faces)
        palette=list(dict.fromkeys(mats))
        for m in palette: me.materials.append(m)
        for p,m,s in zip(me.polygons,mats,smooth):
            p.material_index=palette.index(m);p.use_smooth=s
        if name=='Ice':
            # One scalar per vertex addresses a small embedded roughness ramp.
            uv=me.uv_layers.new()
            for loop in me.loops:
                x,y,z=verts[loop.vertex_index]
                frost=.5+.23*sin(3*x+4*z+sin(5*y))+.17*cos(5*y-3*z)+.09*sin(9*x+6*z)
                uv.data[loop.index].uv=(frost,.5)
        if name=='CRT_Display':
            uv=me.uv_layers.new()
            for l in me.loops: uv.data[l.index].uv=[(0,0),(1,0),(1,1),(0,1)][l.vertex_index]
        ob=bpy.data.objects.new(name,me);scene.collection.objects.link(ob)
        ob.parent=root;ob.location=pivots[name]

    print(file,sum(len(f)-2 for g in groups.values() for f in g[1]),flush=True)
    groups.clear();pivots.clear()
    if not args or 'export' in args:
        bpy.ops.object.select_all(action='DESELECT')
        for ob in [root,*root.children]:ob.select_set(True)
        bpy.context.view_layer.objects.active=root
        bpy.ops.export_scene.gltf(filepath=str(base.parent/'public/assets/models'/(file+'.glb')),use_selection=True,export_yup=True,export_draco_mesh_compression_enable=True,export_draco_mesh_compression_level=6,export_draco_position_quantization=16)
    return root
random.seed(89)
# Pressure vessel, modular outer ceramics
group('HullMain')
outline=[(-.82,-.59),(.82,-.59),(1.14,-.24),(1.14,1.04),(.78,1.36),(-.78,1.36),(-1.14,1.04),(-1.14,-.24)]
def shell(y,k):
    return [V((x*k,y,(z-.38)*k+.38)) for x,z in outline]
sections=[(-1.7,.91),(-1.48,1),(-.95,1),(-.35,1),(.18,1),(.38,.9)]
for (a,h),(b,j) in zip(sections,sections[1:]):
    sweep([shell(b,j),shell(a,h)],grey,False)
    for i in range(8):
        p,q=shell(a,h)[i-1:i+1] if i else (shell(a,h)[-1],shell(a,h)[0])
        t,s=shell(b,j)[i-1:i+1] if i else (shell(b,j)[-1],shell(b,j)[0])
        normal=(t-p).cross(q-p).normalized()
        mid=(p+q+t+s)/4
        sweep([[mid+(v-mid)*.966+normal*l for v in (p,t,s,q)] for l in (0,.036)],white if i!=1 else cream)
mesh(shell(.38,.9),[tuple(reversed(range(8)))],black)
# Front window: gasket, stepped reveals and split pressure glass
window=[(-.84,.26),(.84,.26),(.972,.41),(.972,.94),(.76,1.155),(-.76,1.155),(-.972,.94),(-.972,.41)]
def pane(y,k):
    return [V((x*k,y,.71+(z-.71)*k)) for x,z in window]
for a,b,m in [(shell(-1.7,.91),pane(-1.73,1.045),white),(pane(-1.73,1.045),pane(-1.756,1),steel),(pane(-1.756,1),pane(-1.64,.96),black),(pane(-1.64,.96),pane(-1.57,.91),grey),(pane(-1.57,.91),shell(-1.56,.95),black)]:
    sweep([a,b],m,False)
group('Glass_Viewport')
mesh(pane(-1.645,.96),[tuple(range(8))],glass)
group('HullMain')
for x in (-.658,.658):
    plate((x,-1.66,.704),X,Z,.046,.91,.17,grey)
    plate((x,-1.753,.704),X,Z,.03,.91,.02,steel)
for i in range(15):
    x=(i-7)*.127
    rod((x,-1.73,.16),(x,-1.75,.16),.014,grey,6)
label('VOSKHOD-89',(0,-1.74,.014),X,Z,.168,black)
label('CCCP-ESA',(0,-1.743,-.115),X,Z,.075,red)
for s in (-1,1):
    plate((s*.74,-1.74,-.025),X,Z,.25,.22,.055,black)
    for x in [.69,.79]:
        rod((s*x,-1.78,-.03),(s*x,-1.8,-.03),.038,cyan,12)
    plate((s*1.19,-.65,.74),Y,Z,1.43,.37,.035,cream,.08)
    label('VOSKHOD-89',(s*1.213,-.65,.76),s*Y,Z,.193,black)
    label('CCCP-ESA',(s*1.213,-.65,.615),s*Y,Z,.07,red)
    for y in [-1.31,-.02]:
        for z in [.61,.87]:rod((s*1.2,y,z),(s*1.22,y,z),.018,steel,6)
    for i in range(7):
        plate((s*1.183,-.66+i*.092,1),Y,Z,.052,.09,.02,grey,.012,1)
# Pressure hatch, external handrails, rear manifold
o=V((0,-.599,1.408))
band(o,Z,0,.038,.392,steel,32)
band(o,Z,.038,.062,.347,cream,32)
ring(o+Z*.065,Z,.283,.021,.009,grey)
label('89',o+Z*.067,X,Y,.28,red)
for s in (-1,1):
    for y in (-1.39,-.839,-.267):
        a=V((s*.65,y,1.427))
        rod(a,a+Y*.377,.021,steel)
        for b in (a,a+Y*.377):rod(b-Z*.058,b,.026,grey)
    for i in range(4):
        a=V((s*(.12+.14*i),1.93,.413))
        rod(a,a+Y*.104,.042,steel)
        rod(a+Y*.104,a+Y*.104+Z*(.482-i*.087),.031,steel)
        rod(a+Y*.104+Z*(.482-i*.087),a-Y*.182+Z*(.482-i*.087),.031,steel)
ring((0,1.955,.473),Y,.279,.055,.083,black)
band((0,0,.473),Y,1.916,2.026,.221,grey)
for i in range(5):
    z=.473+(i-2)*.063
    rod((-.145,2.032,z),(.145,2.032,z),.015,cream)
# Capture collar
group('DockRing')
o=V((0,-2.17,-.485))
for y,r,t,d,m in [(.33,.67,.16,.26,grey),(.165,.65,.14,.12,steel),(.076,.62,.12,.07,red),(0,.68,.18,.11,black),(-.07,.655,.13,.044,silver)]:
    ring(o+Y*y,Y,r,t,d,m,48)
for i in range(12):
    a=i*tau/12;u=X*cos(a)+Z*sin(a);p=o+u*.585
    rod(p-Y*.09,p-Y*.12,.032,amber if i%3==0 else grey,8)
    if i in (1,5,7,11):
        rod(p,p-Y*.44,.064,steel,8)
        rod(p-Y*.34,p-Y*.56+u*.08,.078,white,8,.052)
for s in [-1,1]:
    p=V((s*.76,-1.69,.18));q=V((s*.81,-2.63,.4))
    rod(p,q,.076,grey);rod(p+Z*.047,q+Z*.047,.034,silver)
    rod(q,q-Y*.16+Z*.05,.087,red,8,.055)
    rod(q-Y*.16+Z*.05,q-Y*.18+Z*.05,.043,amber)
    rod(o+s*X*.57,p-Y*.59+Z*.14,.056,steel)
group('FoilMLI')
blanket((0,0,-.01),Y,.24,1.91,1.07,gold,72,27)
band((0,0,0),Y,.23,1.93,1.015,grey,48)
for s in [-1,1]:
    blanket((s*1.12,0,.02),Y,.12,1.66,.55,gold,40,18)
    band((s*1.12,0,.02),Y,.127,1.65,.53,gold,32)
    group('HullMain')
    tank=V((s*1.49,0,-.21))
    lathe(tank,Y,[(-1.51,.085),(-1.46,.21),(-1.34,.325),(-1.18,.375),(.99,.375),(1.15,.32),(1.27,.16),(1.31,.08)],white,32)
    for y,h,r,m in [(-1.5,.07,.19,steel),(-1.18,.15,.38,red),(-.98,.044,.38,red),(-.76,.09,.397,grey),(.41,.09,.397,grey),(.84,.13,.38,red)]:
        band(tank,Y,y,y+h,r,m)
    for i in [-1,1]:
        p=tank+Z*.41+i*X*.103
        rod(p-Y*1.02,p+Y*1.33,.032,steel)
        rod(p-Y*1.02,p-Y*1.23-Z*.14,.032,steel)
    # roof radiator with transverse cooling vanes
    plate((s*.43,1.11,1.072),X,Y,.784,1.53,.1,black,.12)
    for i in range(15):
        plate((s*.43,.443+i*.094,1.148),X,Y,.706,.052,.055,steel,.015,1)
    for x in [.064,.795]:rod((s*x,.39,1.15),(s*x,1.84,1.15),.033,silver)
    for i in range(4):
        p=V((s*(.95+i*.089),.19,.69-i*.054))
        q=p+Y*1.65
        rod(p,q,.036,silver if i!=1 else red)
        rod(q,q+Y*.19-Z*.3,.036,steel)
        rod(p,p-Y*.08-Z*.24,.036,steel)
    # hinged telemetry mast and folded panel
    p=V((s*1.12,-1.13,.99)); q=V((s*1.71,-.97,1.264))
    rod(p,q,.043,steel);rod(q,q-Y*.71,.021,silver)
    rod(q-Y*.71,q-Y*.75,.035,red)
    plate(q+Y*.55,X,Y,.46,1.15,.055,cream)
    for i in range(6):plate(q+Y*(.09+i*.181)+Z*.031,X,Y,.414,.163,.012,pv,.006,1)
    for front,y in [('F',-1.18),('R',1.25)]:
        p=V((s*1.63,y,.47))
        group('RCS_'+front+('L' if s>0 else 'R'),p)
        rod(p-X*s*.57,p,.125,steel)
        lathe(p,Y,[(-.21,.134),(-.15,.202),(.15,.202),(.21,.134)],cream,12)
        for w in [X*s,Z,-Y,Y]:
            lathe(p,w,[(.153,.098),(.226,.074),(.268,.055),(.385,.112),(.385,.084),(.25,.035)],grey,14)
            ring(p+w*.38,w,.116,.02,.024,silver,14)
    group('Engine_'+('L' if s>0 else 'R'),(s*.687,1.87,-.276))
    p=V((s*.687,0,-.276))
    band(p,Y,1.72,2.025,.567,grey,36)
    ring(p+Y*1.98,Y,.58,.108,.11,steel,36)
    lathe(p,Y,[(1.99,.356),(2.16,.26),(2.29,.319),(2.59,.516),(2.81,.585),(2.81,.548),(2.59,.478),(2.29,.281),(2.16,.227)],grey,40)
    for y,r in [(2.08,.333),(2.19,.293),(2.32,.353),(2.46,.453),(2.63,.553),(2.792,.595)]:
        ring(p+Y*y,Y,r,.035,.036,steel,32)
    for i in range(16):
        a=i*tau/16;u=X*cos(a)+Z*sin(a)
        rod(p+Y*2.28+u*.318,p+Y*2.62+u*.539,.013,silver,5)
        rod(p+Y*1.96+u*.47,p+Y*2.18+u*.283,.029,gold,6)
    band(p,Y,2.16,2.21,.25,hot,32)
    ring(p+Y*2.49,Y,.429,.028,.026,hot)
    group('FoilMLI')
# tilted cockpit instrument binnacle
group('CockpitInterior')
U=-X; W=(Z*.875-Y*.484).normalized(); N=U.cross(W)
C=V((0,-1.185,.153))
def dash(x,z,h=0):return C+U*x+W*z+N*h
def panel(x,z,h,w,b,d,m,r=.018):plate(dash(x,z,h),U,W,w,b,d,m,r)
panel(0,-.128,-.113,2.197,.718,.22,grey,.105)
panel(0,.207,-.072,2.09,.067,.17,black,.032)
panel(0,-.033,.008,.582,.48,.082,black,.062)
panel(0,-.024,.05,.532,.427,.035,steel,.055)
panel(0,-.012,.072,.501,.362,.04,black,.05)
panel(0,-.012,.094,.452,.315,.015,grey,.039)
group('CRT_Display')
mesh([dash(x,z-.012,.103) for x,z in [(-.211,-.14),(.211,-.14),(.211,.14),(-.211,.14)]],[(0,1,2,3)],crt)
group('CockpitInterior')
for s in [-1,1]:
    panel(s*.653,-.046,.007,.669,.46,.036,cream,.042)
    panel(s*.625,.093,.03,.55,.126,.023,black)
    label('PWR   /   BUS' if s<0 else 'RCS   /   AUTO',dash(s*.625,.124,.044),U,W,.035,amber)
    for i in range(12):
        panel(s*(.402+i*.04),.068,.046,.031,.029,.01,amber if i<7 else (cyan if i==9 else grey),.005)
    for i in range(6):
        x=s*(.395+i*.09)
        panel(x,-.075,.028,.079,.146,.015,grey,.01)
        band(dash(x,-.077),N,.036,.057,.026,black,10)
        rod(dash(x,-.077,.055),dash(x,-.077+(-1)**i*.038,.113),.009,silver,8,.014)
        panel(x,-.021,.04,.035,.013,.01,red if i%2 else amber,.004)
    for x in (.35,.958):
        for z in (.154,-.23):
            band(dash(x*s,z),N,.025,.033,.012,steel,6)
    for i in range(3):
        a=dash(s*(.41+i*.167),-.211,.036)
        band(a,N,0,.046,.047,black,14)
        band(a,N,.046,.052,.038,steel,14)
    a=V((-s*.526,-.785,-.17))
    band(a,Z,-.31,0,.127,grey,16)
    group('Stick_'+('R' if s>0 else 'L'),a)
    lathe(a,Z,[(0,.108),(.043,.099),(.086,.061),(.25,.037),(.3,.061),(.439,.059)],black,14)
    for i in range(5):band(a,Z,.213+i*.036,.224+i*.036,.062,grey,12)
    plate(a+Z*.435,U,Z,.169,.132,.113,grey,.048)
    band(a+Z*.435,Y,.055,.069,.043,black,16)
    band(a+Z*.435,Y,.069,.081,.03,red,16)
    band(a+X*s*.042,Z,.493,.519,.028,amber,12)
    group('CockpitInterior')
    for x in [.55,.905]:
        rod((s*x,-1.58,1.168),(s*x,-.11,1.277),.038,steel)
    for i in range(6):
        plate((s*1.078,-.24-i*.19,.643),Y,Z,.174,.786,.066,grey,.06)
    rod((s*.91,-1.521,.468),(s*.91,-1.521,.937),.015,amber)
# Auxiliary phosphor repeaters in the side consoles
phosphor=mat('AuxPhosphor','b24708',0,.32,.85)
for s in (-1,1):
    a=V((s*.989,-.42,.446))
    plate(a,Y,Z,.606,.435,.128,black,.065)
    plate(a-X*s*.072,Y,Z,.506,.326,.03,steel,.052)
    plate(a-X*s*.092,Y,Z,.465,.292,.023,phosphor,.047)
    for j in range(6):
        b=a-X*s*.107+Z*(j-2.5)*.037-Y*.153
        rod(b,b+Y*(.281-.024*(j%3)),.006,amber,5)
    for j in range(4):
        b=a-X*s*.079+Z*.184+Y*(j-1.5)*.061
        rod(b,b-X*s*.014,.012,amber if j!=2 else cyan,6)
tug=finish('TugRoot','voskhod89_tug')
# Inspection stage. Ambient environment invisible to camera.
scene.render.engine='CYCLES'
scene.cycles.device='CPU';scene.cycles.samples=40
scene.cycles.use_denoising=True;scene.cycles.denoiser='OPENIMAGEDENOISE'
scene.cycles.use_adaptive_sampling=False
scene.render.resolution_x=1280;scene.render.resolution_y=720;scene.render.resolution_percentage=100
scene.view_settings.view_transform='AgX'
scene.view_settings.look='AgX - Medium High Contrast'
world=scene.world=bpy.data.worlds.new('Void');world.use_nodes=True
nt=world.node_tree
def node(t):return nt.nodes.new('ShaderNode'+t)
def link(a,b):nt.links.new(a,b)
bg=nt.nodes.get('Background');bg.inputs[0].default_value=(.11,.15,.22,1)
bg.inputs[1].default_value=.54
stars=node('TexVoronoi');stars.inputs['Scale'].default_value=108
link(node('TexCoord').outputs['Normal'],stars.inputs[0])
ramp=node('ValToRGB');ramp.color_ramp.elements[0].position=.002
ramp.color_ramp.elements[0].color=(6,8,11,1)
ramp.color_ramp.elements[1].position=.051
ramp.color_ramp.elements[1].color=(.001,.002,.005,1)
link(stars.outputs[0],ramp.inputs[0])
mix=node('MixRGB')
link(node('LightPath').outputs[0],mix.inputs[0])
mix.inputs[1].default_value=(.11,.15,.22,1)
link(ramp.outputs[0],mix.inputs[2]);link(mix.outputs[0],bg.inputs[0])
def light(pos,energy,color,kind='SUN'):
    bpy.ops.object.light_add(type=kind,location=pos)
    l=bpy.context.object;l.data.energy=energy;l.data.color=color
    l.rotation_euler=(-V(pos)).to_track_quat('-Z','Y').to_euler()
    if kind=='SUN':l.data.angle=.07
    else:l.data.shadow_soft_size=.24
    return l
sun=light((5,-4,6),8,(1,.86,.67))
rim=light((-5,4,2),10,(.39,.64,1))
fill=light((3,5,-2),2,(.7,.83,1))
light((0,-.71,.63),15,(1,.52,.218),'POINT')
light((0,-1.21,.98),4,(.5,.68,1),'POINT')
light((0,-.28,.37),5,(.48,.68,1),'POINT')
bpy.ops.object.camera_add()
cam=scene.camera=bpy.context.object
cam.data.clip_start=.01
def render(name,eye,look,lens):
    if args and name not in args:return
    cam.location=eye;cam.rotation_euler=(V(look)-V(eye)).to_track_quat('-Z','Y').to_euler()
    cam.data.lens=lens
    scene.render.filepath=str(base/'renders'/(name+'.png'))
    bpy.ops.render.render(write_still=True)
# Scope trace is superseded by live canvas at runtime.
group('InspectionTrace')
def trace(pts,r=.0012,m=amber):
    for a,b in zip(pts,pts[1:]):rod(dash(*a,.105),dash(*b,.105),r,m,4)
for i in range(-4,5):
    trace([(i*.044,-.14),(i*.044,.117)],.00048)
for i in range(-2,3):trace([(-.2,i*.044-.012),(.2,i*.044-.012)],.00048)
trace([(i*.002,.086*sin(i*.213)*exp(-i*i/1250)+.009*sin(i*.46)-.012) for i in range(-97,98)],.0022)
# Add trace to preview only
saved=args;args=['preview']
traceRoot=finish('Scope','scope')
args=saved
render('tug_front34',(5.77,-8.36,3.13),(0,0,-.182),44)
render('tug_rear34',(-5.7,8.54,3.8),(0,.12,-.127),45)
bpy.data.objects['Glass_Viewport'].hide_render=True
render('tug_cockpit',(0,-.145,.70),(0,-1.145,.70-tan(radians(13))),17.537)
for ob in [*tug.children,*traceRoot.children]:ob.hide_render=True
for ob in scene.objects:
    if ob.type=='LIGHT' and ob.data.type=='POINT':ob.hide_render=True
# ZARYA-7, 12 pressurised sectors
group('DockBay')
O=V((0,0,0))
for y,r,t,d,m in [(0,5.1,1.65,5.7,grey),(-2.96,5.3,1.94,.32,white),(-3.26,4.74,1.27,.39,black),(-3.56,4.45,1,.3,steel),(-3.78,4.18,.6,.18,red),(2.92,5.23,1.9,.32,steel)]:
    ring(Y*y,Y,r,t,d,m,40)
for i in range(12):
    a=i*pi/6
    u=X*cos(a)+Z*sin(a);v=-X*sin(a)+Z*cos(a)
    p=u*19.7
    group('BeaconRing')
    for y in [-3.92,3.13]:
        rod(u*3.85+Y*y,u*3.85+Y*(y-.15),.203,green if i%3 else amber,8)
    group('Habitat')
    lathe(p,v,[(-5.22,.85),(-4.47,1.61),(-3.95,1.94),(3.95,1.94),(4.47,1.61),(5.22,.85)],white if i!=8 else grey,16)
    for b in (-3.88,3.48):band(p,v,b,b+.4,1.983,red if i%3==0 else grey,16)
    blanket(p,v,-3.3,-1.45,2,gold,18,5)
    for j in range(3):
        q=p+v*(j*1.19-.59)
        band(q,Y,-2.07,-1.8,.363,black,10)
        band(q,Y,-2.13,-2.07,.231,amber if (i+j)%5==0 else steel,10)
    for j in (-1,1):
        ring(p+v*j*3.72,v,2.015,.14,.113,silver,16)
        rod(p+Y*1.74+u*j*.98-v*4,p+Y*1.74+u*j*.98+v*4,.16,steel)
        rod(p-Y*1.55+u*j*1.32-v*3.65,p-Y*1.55+u*j*1.32+v*3.65,.087,silver)
        ring(p+v*j*4.17,v,1.926,.17,.164,steel,16)
    for j in range(3):
        a1=u*4.28+v*(j-1)*.316
        rod(a1-Y*3.13,a1-Y*3.21,.085,grey,6)
    q=(u*cos(pi/12)+v*sin(pi/12))*20.397
    rod(q-Y*1.25,q+Y*1.25,1.36,steel,10)
    if i%2==0:
        for s in [-1,1]:
            rod(u*4+Y*s*1.22,u*18+Y*s*1.22,.26,cream)
            rod(u*4+v*s*1.24,u*18+v*s*1.24,.171,steel)
        for j in range(6):
            rod(u*(5+2.16*j)+Y*(-1)**j*1.22,u*(7.16+2.16*j)-Y*(-1)**j*1.22,.145,white,6)
        rod(u*5,u*18,.49,grey,10)
        band(O,u,6,8,.95,gold,12)
group('Uplink')
p=V((-13,-5,14))
w=V((-.33,-1,.37)).normalized()
rod((-14,0,14),p,.8,steel,12)
lathe(p,w,[(1.56,5.05),(.64,3.42),(.1,1.28),(0,.12),(-.23,.12),(-.18,1.28),(.43,3.42),(1.42,5.05)],cream,32,False)
ring(p+w*1.47,w,5.12,.205,.25,steel)
for i in range(4):
    a=i*pi/2
    u,v,_=frame(w)
    rod(p+w*1.5+(u*cos(a)+v*sin(a))*5,p+w*4.6,.085,steel)
band(p,w,4.3,5.33,.49,gold)
plate((0,-3.56,4.9),X,Z,4.32,.94,.145,white,.18)
label('ZARYA-7',(0,-3.639,4.9),X,Z,.77,black)
station=finish('StationRoot','station_ring')
group('Canister')
lathe(O,Z,[(sin(i*pi/20)*.894,cos(i*pi/20)*.894) for i in range(-9,10)],steel,36)
for z,r,t,m in [(-.734,.566,.139,grey),(-.46,.815,.117,black),(-.348,.865,.073,red),(0,.909,.23,white),(.36,.867,.083,grey),(.72,.605,.15,cream),(.826,.449,.109,grey)]:
    band(O,Z,z-t/2,z+t/2,r,m,32)
blanket(O,Z,.405,.674,.781,gold,40,9)
for i in range(8):
    u=X*cos(i*pi/4)+Y*sin(i*pi/4)
    band(Z*.207,u,.83,.898,.083,black,10)
    band(Z*.207,u,.898,.907,.059,cyan,10)
    rod(u*.563-Z*.78,u*.817-Z*.455,.032,silver)
for s in [-1,1]:
    q=X*.73*s+Z*.535
    rod(q,q+X*s*.508+Z*.29,.053,grey)
    rod(q+X*s*.508+Z*.29,q+X*s*1.357+Z*.64,.023,silver)
    rod(q+X*s*1.357+Z*.64,q+X*s*1.43+Z*.673,.044,red)
group('BeaconDome')
lathe(O,Z,[(.859+.324*sin(i*pi/16),.359*cos(i*pi/16)) for i in range(8)],dome,28)
capsule=finish('CapsuleRoot','signal_capsule')
group('Array')
for i in range(5):
    u=V((1,0,max(0,i-2)*.27)).normalized()
    p=X*(i-2)*2.13+Z*[0,0,0,.28,1.08][i]
    if i<4:plate(p,u,Y,2.12,3,.084,steel)
    for j in range(4):
        for k in range(6):
            if i==4 and k<j:continue
            q=p+u*((j-1.5)*.495)+Y*((k-2.5)*.472)
            v=u.cross(Y)
            if i==4:plate(q,u,Y,.495,.472,.084,steel,.02,1)
            mesh([q+u*a*.241+Y*b*.229+v*.045 for a,b in [(-1,-1),(1,-1),(1,1),(-1,1)]],[(0,1,2,3)],pv)
    for s in [-1,1]:
        rod(p-u*1.14+Y*s*1.48,p+u*1.14+Y*s*1.48,.062,cream)
        rod(p-u+Y*s*1.45,p+u-Y*s*1.45-Z*.214,.046,grey)
    rod(p-u*1.14-Z*.173,p+u*1.14-Z*.173,.156,grey)
blanket((-5,0,0),X,-.66,.21,.453,gold,16,8)
for i in range(12):
    q=V((-5.57,random.uniform(-.451,.451),.166))
    mesh([q,q+Y*.19,q+V((random.uniform(-.76,-.1),.18,random.uniform(-.3,.3)))],[(0,1,2)],gold)
wing=finish('DebrisRoot','solar_debris')
group('Ice')
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4)
ob=bpy.context.object
verts=[]
for vert in ob.data.vertices:
    x,y,z=vert.co
    # Skewed spine, a pinched end and intersecting fracture planes.
    k=1+.10*sin(4*x+2*y-3*z)+.055*cos(8*y+5*z)+.026*sin(13*x-9*z)
    k+=random.uniform(-.022,.022)
    k*=min(1,.83/max(.01,.72*x-.51*y+.47*z),.84/max(.01,-.32*x+.94*z),
           .88/max(.01,-.81*x-.54*z),.80/max(.01,-.88*y-.47*z))
    taper=1-.19*x
    verts.append((3.53*x*k,1.97*y*k*taper+.27*z,2.04*z*k*taper+.94*x+.24*sin(4*x)))
mesh(verts,[tuple(f.vertices) for f in ob.data.polygons],ice)
bpy.data.objects.remove(ob,do_unlink=True)
# Frost collects in bands between exposed clear cleavage faces.
nt=ice.node_tree
bsdf=nt.nodes.get('Principled BSDF')
bsdf.inputs['Subsurface Weight'].default_value=.065
bsdf.inputs['Subsurface Scale'].default_value=.12
# glTF uses green for roughness and blue for metallic.
ramp=bpy.data.images.new('IceFrost',width=64,height=2,alpha=False)
ramp.colorspace_settings.name='Non-Color'
ramp.pixels=[c for j in range(2) for i in range(64) for c in (1,.12+.37*i/63,.32,1)]
ramp.pack()
tex=nt.nodes.new('ShaderNodeTexImage')
tex.image=ramp
tex.extension='EXTEND'
channels=nt.nodes.new('ShaderNodeSeparateColor')
nt.links.new(tex.outputs['Color'],channels.inputs[0])
nt.links.new(channels.outputs['Green'],bsdf.inputs['Roughness'])
nt.links.new(channels.outputs['Blue'],bsdf.inputs['Metallic'])
rock=finish('IceRoot','ice_rock')
station.location=(-17,0,0);station.rotation_euler=(.225,.107,-.32)
capsule.location=(20,-3,7);capsule.scale=(6,)*3;capsule.rotation_euler=(.18,-.244,.16)
rock.location=(32,0,-10);rock.scale=(1.68,)*3
wing.location=(14,0,-10);wing.scale=(1.84,)*3;wing.rotation_euler=(1.19,-.36,-.19)
render('space_assets_showcase',(0,-94,0),(0,0,0),39)
