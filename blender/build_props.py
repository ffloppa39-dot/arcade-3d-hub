"""German motorway fittings and instanced alpine vegetation for AUTOBAHN APEX.

Blender 4.5.9 --background --python-exit-code 1 --python blender/build_props.py
Pass -- export, -- render, -- signs, -- trees or individual asset stems for quick rebuilds.
No external fonts, images, caches or working files. All coordinates are in metres.
"""
from pathlib import Path
from math import sin, cos, atan2, sqrt, pi, copysign
import random, runpy, sys
import bpy
import numpy as np
from mathutils import Vector as V

# run_path keeps this pair of scripts self-contained without writing a __pycache__.
lib=runpy.run_path(str(Path(__file__).resolve().with_name('build_traffic.py')),run_name='traffic_library')
Mesh,material,sRGB,fresh,stage,look,light,load,export,render,clamp,mix,ease,seq=(
    lib[k] for k in 'Mesh material sRGB fresh stage look light load export render clamp mix ease seq'.split())
PROPS=lib['MODELS']/'props'
TAU=2*pi
args=lib['args']
WHITE='f4f5ef'; RED='ce1021'; INK='11151a'; GALV='a4afb8'; RUBBER='24282a'
SIGNS=('sign_narrow_right','sign_narrow_left','sign_speed_120','sign_chevron')
HEIGHTS={'traffic_cone':.75,'sign_narrow_right':2.4,'sign_narrow_left':2.4,'sign_speed_120':2.4,
         'sign_chevron':1.8,'delineator_post':1.05,'tree_pine':15.,'tree_birch':12.5,'bush_alpine':1.4}
LIMITS={'tree_pine':2500,'tree_birch':2500,'bush_alpine':600}

def rndrect(w,h,r,n=5):
    return [(sx*(w*.5-r)+r*cos(a),sy*(h*.5-r)+r*sin(a))
        for j,(sx,sy) in enumerate(((1,1),(-1,1),(-1,-1),(1,-1)))
        for a in seq(pi*.5*j,pi*.5*(j+1),n)]
def circle(r,n=64):
    return [(r*cos(i*TAU/n),r*sin(i*TAU/n)) for i in range(n)]
def triangle(w,base,r,n=10):
    corners=((w*.5-r*sqrt(3),base+r,-pi/2),(0,base+w*sqrt(3)*.5-2*r,pi/6),
             (-w*.5+r*sqrt(3),base+r,5*pi/6))
    return [(x+r*cos(a),z+r*sin(a)) for x,z,t in corners for a in seq(t,t+TAU/3,n)]
def prism(buf,mat,col,bands,cap=True):
    rows=[[buf.vert((x,y,h),col) for x,y in contour] for h,contour in bands]
    buf.grid(rows,mat,flip=True,loop=True)
    if cap:
        buf.face(rows[0],mat,False,True)
        buf.face(rows[-1],mat,False)
def traffic_cone():
    g=Mesh()
    foot=material('Mat_VulcanisedRubber','ffffff',.018,.72,tint=True)
    skin=material('Mat_ReflectivePVC','ffffff',.03,.335,.14,tint=True)
    orange='ff5206'
    prism(g,foot,'202329',[(z,rndrect(w,w,r,3)) for z,w,r in
          [(0,.425,.040),(.009,.444,.043),(.021,.444,.043),(.025,.435,.041),
           (.036,.435,.041),(.04,.444,.043),(.052,.44,.042),(.069,.399,.033)]])
    prism(g,foot,'313337',[(.067,circle(.187,24)),(.076,circle(.183,24)),(.082,circle(.168,24))])
    def radius(z):return .165-(z-.087)*.184
    rows=[(.079,.168),(.087,.165),(.104,.156),(.12,radius(.12)),(.219,radius(.219)),
          (.221,radius(.221)+.001),(.341,radius(.341)+.001),(.343,radius(.343)),
          (.453,radius(.453)),(.455,radius(.455)+.001),(.567,radius(.567)+.001),(.569,radius(.569)),
          (.703,radius(.703)),(.721,.048),(.743,.047),(.75,.041),(.75,.029),
          (.741,.026),(.683,.028)]
    for i,(a,b) in enumerate(zip(rows,rows[1:])):
        col=WHITE if i in (5,9) else orange if i<16 else '74301a'
        prism(g,skin,col,[(z,circle(r,24)) for z,r in (a,b)],False)
    g.poly([(x,y,.683) for x,y in circle(.028,24)],foot,(0,0,1),INK)
    return g

class Sign:
    """All artwork is vector geometry. From Blender +Y, the driver's right is local -X."""
    def __init__(self,key):
        self.g=g=Mesh()
        self.m=material('Mat_RetroreflectiveSheet','ffffff',.04,.385,.09,tint=True)
        self.steel=material('Mat_GalvanisedSteel','ffffff',.73,.39,tint=True)
        height=HEIGHTS[key]
        if key.startswith('sign_narrow'):
            W=1.218; radius=.080
            self.base=base=height-(W*sqrt(3)*.5-radius)
            def path(i,r):
                return triangle(W-2*sqrt(3)*i,i,r)
            shape=path(0,radius)
            border=path(.008,radius-.008)
            ink=path(.019,radius-.019)
            centre=path(.101,.025)
            cross=base+.36
            self.back(shape)
            self.ring(shape,border,'aeb6bc')
            self.ring(border,ink,WHITE)
            self.ring(ink,centre,RED)
            self.fill(centre,WHITE)
            side=1 if key.endswith('right') else -1
            self.stroke([(-side*.119,.187),(-side*.119,.600)],.050)
            self.stroke([(side*(.210-.154*ease((z-.28)/.213)),z)
                         for z in [.187,.28]+seq(.28,.493,10)[1:]+[.600]],.05)
            offsets=(-.205,.077)
        elif key=='sign_speed_120':
            self.base=cross=height-.435
            shape=circle(.435,80)
            self.back(shape)
            for r1,r2,col in ((.435,.429,'aeb6bc'),(.429,.421,WHITE),(.421,.341,RED)):
                self.ring(circle(r1,80),circle(r2,80),col)
            self.fill(circle(.341,80),WHITE)
            self.speed()
            offsets=(-.208,.208)
        else:
            self.base=cross=height-.302
            shape=rndrect(.64,.604,.031)
            self.back(shape)
            self.ring(shape,rndrect(.628,.592,.025),'adb6bd')
            self.ring(rndrect(.628,.592,.025),rndrect(.612,.576,.021),WHITE)
            self.fill(rndrect(.612,.576,.021),RED)
            # German direction board, white right-pointing chevron on a red field.
            self.fill([(-.241,-.287),(-.022,-.287),(.243,0),(-.022,.287),(-.241,.287),(.019,0)],WHITE,.028)
            offsets=(-.14,.14)
        # The mounting post and face together reach the specified installed height.
        pole=-.056;top=cross+max(offsets)+.116
        g.rod((0,pole,0),(0,pole,top),.034,.034,self.steel,16,GALV)
        g.rod((0,pole,0),(0,pole,.052),.051,.047,self.steel,16,'6e7882')
        g.rod((0,pole,top-.009),(0,pole,top+.014),.036,.033,self.steel,16,'767f84')
        for off in offsets:
            z=cross+off
            width=.34 if off>0 else .46
            g.box((0,-.001,z),(width,.027,.041),self.steel,'b7bfc5')
            g.box((0,-.046,z),(.115,.055,.043),self.steel,'8d99a4')
            g.rod((0,pole,z-.018),(0,pole,z+.018),.041,.041,self.steel,14,'b4bfc7')
            for side in (-1,1):
                g.rod((side*.046,-.043,z),(side*.046,-.091,z),.008,.008,self.steel,6,'818a92')
    def xyz(self,p,depth):
        return (-p[0],depth,self.base+p[1])
    def back(self,path):
        self.g.poly([self.xyz(p,.010) for p in path],self.steel,(0,-1,0),GALV)
        self.g.patch([[self.xyz(p,y) for p in path] for y in (.010,.025)],self.steel,True,True,True,'9daab2')
    def fill(self,path,col,depth=.025):
        self.g.poly([self.xyz(p,depth) for p in path],self.m,(0,1,0),col)
    def ring(self,outer,inner,col,depth=.025):
        self.g.patch([[self.xyz(p,depth) for p in path] for path in (outer,inner)],self.m,True,False,True,col)
    def stroke(self,path,width):
        # A continuous mitered strip, so adjacent parts of a number cannot z-fight.
        pts=[V(p) for p in path]; rows=[]
        for i,p in enumerate(pts):
            u=(p-pts[i-1]).normalized() if i else (pts[1]-p).normalized()
            v=(pts[i+1]-p).normalized() if i<len(pts)-1 else u
            bisector=(u+v).normalized()
            n=V((-bisector.y,bisector.x))*(width*.5/max(.27,bisector.dot(v)))
            rows.append([self.xyz(p-n,.028),self.xyz(p+n,.028)])
        self.g.patch(rows,self.m,False,False,c=INK)
    def speed(self):
        # DIN-style numerals with a straight-backed 1, diagonal 2 and two flat-sided ovals.
        self.fill([(-.280,.091),(-.218,.145),(-.178,.145),(-.178,-.145),
                   (-.224,-.145),(-.224,.092),(-.280,.042)],INK,.028)
        def cubic(a,b,c,d,n):
            A,B,C,D=map(V,(a,b,c,d))
            return [A*(1-t)**3+3*B*(1-t)**2*t+3*C*(1-t)*t*t+D*t**3 for t in seq(0,1,n)]
        arc=cubic((-.108,.057),(-.106,.146),(.032,.146),(.032,.059),12)
        arc+=cubic((.032,.059),(.032,.018),(.002,-.002),(-.017,-.024),5)[1:]
        self.stroke(arc+[(-.103,-.119),(-.103,-.125),(.052,-.125)],.042)
        def oval(rx,ry):
            def p(a):return copysign(abs(a)**.727,a)
            return [(.188+rx*p(cos(a)),ry*p(sin(a))) for a in seq(0,TAU,44)[:-1]]
        self.ring(oval(.092,.148),oval(.048,.105),INK,.028)

def delineator():
    g=Mesh()
    m=material('Mat_Leitpfosten','ffffff',.04,.465,tint=True)
    ref=material('Mat_Catadioptric','ffffff',.17,.216,.31,tint=True)
    cross=rndrect(.138,.081,.021,4)
    # Chamfered white post, raked paint boundaries and slanted cap.
    def edge(k,x):
        return (0.,.065,.614-.52*x,.915-.52*x,1.042-.116*x)[k]
    for i,col in enumerate(('2b2d2d','f1f3ed','111516','f6f6f1')):
        rows=[[(x,y,edge(j,x)) for x,y in cross] for j in (i,i+1)]
        g.patch(rows,m,True,True,True,col)
    g.poly([(x,y,edge(4,x)) for x,y in cross],m,(0,0,1),'c7ceca')
    g.poly([(x,y,0) for x,y in cross],m,(0,0,-1),INK)
    for w,h,d,col in ((.057,.178,.041,'575c58'),(.047,.163,.043,'fffdec')):
        g.poly([(x,d,z+.764) for x,z in rndrect(w,h,.006,3)],ref,(0,1,0),col)
    for z in (.698,.827):
        g.rod((0,-.04,z),(0,-.046,z),.029,.029,m,20,'55595c')
        g.rod((0,-.046,z),(0,-.048,z),.024,.024,ref,20,'ff9620')
    for side in (-1,1):
        g.poly([(side*.0698,y,.764-side*.032+z) for y,z in rndrect(.028,.109,.005,2)],
               ref,(side,0,0),'f78b16')
    return g

def scaled(c,k):
    return tuple(clamp(v*k) for v in sRGB(c))

class FoliageMap:
    """Pack a procedurally drawn branch into one RGBA texture. UV (0.012,0.012)
    is an opaque white swatch for the trunks and branch forks."""
    def __init__(self,conifer):
        self.rng=random.Random(3104 if conifer else 891)
        self.n=512
        self.px=np.zeros((self.n,self.n,4),dtype=np.float32)
        self.px[:,:,:3]=.81
        if conifer:self.spruce()
        else:self.birch()
        self.px[:19,:19]=1.
        self.ratio=1.
        im=bpy.data.images.new('Spruce sprays' if conifer else 'Birch leaves',
                               width=self.px.shape[1],height=self.n,alpha=True,float_buffer=False)
        im.file_format='PNG'; im.alpha_mode='STRAIGHT';im.colorspace_settings.name='sRGB'
        im.pixels.foreach_set(self.px.ravel());im.update();im.pack()
        assert im.packed_file is not None
        self.image=im

    def dab(self,a,b,w,value,leaf=False):
        x0,y0=a; x1,y1=b
        x0,y0,x1,y1=[(x*.90+.05)*(self.n-1) for x in (x0,y0,x1,y1)]
        w*=.9*self.n
        xlo=max(21,int(min(x0,x1)-w-2));xhi=min(self.n-2,int(max(x0,x1)+w+3))
        ylo=max(21,int(min(y0,y1)-w-2));yhi=min(self.n-2,int(max(y0,y1)+w+3))
        if xlo>=xhi or ylo>=yhi:return
        dx=x1-x0;dy=y1-y0; l2=dx*dx+dy*dy
        if l2<1.e-6:return
        Y,X=np.ogrid[ylo:yhi,xlo:xhi]
        u=((X-x0)*dx+(Y-y0)*dy)/l2
        v=((Y-y0)*dx-(X-x0)*dy)/sqrt(l2)
        if leaf:
            width=w*np.sin(pi*u.clip(0,1))**.77*(1.19-.45*u)*(1+.073*np.sin(11*pi*u))
            color=value*(.89+.143*u+.077*(v<0)+.10*(np.abs(v)<.75))
        else:
            width=w*(1.25-.68*u);color=value*(.86+.14*u)
        mask=(u>=0)&(u<=1)&(np.abs(v)<width)
        px=self.px[ylo:yhi,xlo:xhi]
        for k in range(3):px[:,:,k][mask]=np.minimum(1,color[mask])
        px[:,:,3][mask]=1.
    def spruce(self):
        rng=self.rng
        self.dab((.5,-.01),(.507,1.),.012,.55)
        for j in range(24):
            for side in (-1,1):
                v=(j+.6+rng.random()*.56)/26
                x=.5+side*.006
                span=(.29+.176*sin(pi*(.5+v)))*(1-v**4)*rng.uniform(.76,1.04)
                h=min(.987-v,.052+rng.uniform(.08,.21))
                tip=(x+side*span,v+h)
                self.dab((x,v),tip,.009,rng.uniform(.51,.71))
                for k in range(16):
                    t=(k+rng.random())/17
                    a=(x+side*span*t,v+h*t)
                    for s in (-1,1):
                        reach=.042*(1-t*.56)*rng.uniform(.53,1.16)
                        dx=side*reach*1.36
                        dy=reach*(s*1.05+.25)
                        self.dab(a,(a[0]+dx,a[1]+dy),rng.uniform(.0023,.0062),rng.uniform(.69,1.07))
        for j in range(39):
            v=.842+j*.00383
            self.dab((.505,v),(.506+(-1)**j*.047,.033+v),.0037,.94)
    def birch(self):
        rng=self.rng
        self.dab((.50,.013),(.526,.857),.009,.46)
        for j in range(21):
            side=(-1)**j
            h=.10+j*.034
            span=(.316+.074*sin(j*.28))*rng.uniform(.73,1.1)*(1-.51*h)
            a=V((.50+.026*h,h))
            b=V((a.x+side*span,min(.91,h+rng.uniform(.104,.323))))
            self.dab(a,b,.0038,.63)
            for k in range(6):
                p=a.lerp(b,(k+.64)/6)
                q=p+V((side*rng.uniform(.019,.088),rng.uniform(-.061,.080)))
                self.dab(p,q,.0023,.58)
                for f in range(6):
                    angle=rng.uniform(0,TAU)
                    length=rng.uniform(.044,.112)
                    base=q.lerp(p,rng.uniform(0,.76))
                    tip=base+V((cos(angle),sin(angle)))*length
                    self.dab(base,tip,length*rng.uniform(.218,.423),rng.uniform(.64,1.1),True)

    def shader(self,key):
        m=material('Mat_'+key,'ffffff',0.,.82,tint=True,double=True)
        tree=m.node_tree;nodes=tree.nodes
        bsdf=nodes.get('Principled BSDF')
        vc=next(n for n in nodes if n.type=='VERTEX_COLOR')
        vc.location=(-840,490)
        tex=nodes.new('ShaderNodeTexImage');tex.image=self.image
        tex.location=(-840,210);tex.extension='EXTEND'
        mul=nodes.new('ShaderNodeMix');mul.data_type='RGBA';mul.blend_type='MULTIPLY'
        mul.inputs[0].default_value=1.;mul.location=(-411,410)
        tree.links.new(tex.outputs['Color'],mul.inputs[6])
        tree.links.new(vc.outputs['Color'],mul.inputs[7])
        tree.links.new(mul.outputs[2],bsdf.inputs['Base Color'])
        cut=nodes.new('ShaderNodeMath');cut.operation='GREATER_THAN';cut.inputs[1].default_value=.41
        cut.location=(-350,-244)
        tree.links.new(tex.outputs['Alpha'],cut.inputs[0])
        tree.links.new(cut.outputs[0],bsdf.inputs['Alpha'])
        m.surface_render_method='DITHERED'
        return m

Z=V((0,0,1))
def ray(a):
    return V((cos(a),sin(a),0))
def texuv(u,v):
    return (.05+u*.9,.05+v*.9)

class Grove:
    def __init__(self,kind):
        self.kind=kind
        pine=kind=='tree_pine'
        self.r=random.Random({'tree_pine':3941,'tree_birch':545,'bush_alpine':1973}[kind])
        self.g=Mesh()
        atlas=FoliageMap(pine)
        self.ratio=atlas.ratio
        self.m=atlas.shader(kind)
        if pine:self.pine()
        else:self.deciduous(kind=='bush_alpine')
        # Keep the exact trunk contact and specified height after seeding the sprays.
        assert min(p[2] for p in self.g.verts)>-.001
        scale=HEIGHTS[kind]/max(p[2] for p in self.g.verts)
        self.g.verts=[(x,y,max(0,z*scale)) for x,y,z in self.g.verts]

    def trunk(self,profile,n,bark):
        r=self.r;g=self.g
        streaks=[r.uniform(.62,1.17) for _ in range(n)]
        rows=[]
        for p,rad in profile:
            rows.append([g.vert(p+ray(TAU*j/n)*rad,scaled(bark,streaks[j]*r.uniform(.86,1.1))) for j in range(n)])
        g.grid(rows,self.m,True,loop=True)
        g.face(rows[0],self.m,False,True);g.face(rows[-1],self.m,False)

    def spray(self,base,tip,width,fold,col,sub=1,curve=None):
        """Bent leaf spray, two faces across its centre vein. Ends may curve, twist or sag."""
        rows=[]
        for i in range(sub+1):
            v=i/sub
            p=base.lerp(tip,v)
            if curve is not None:p+=curve*sin(pi*v)
            row=[]
            for u in (0.,.5,1.):
                edge=abs(u*2-1)
                q=p+width*(u-.5)*(1.05-.13*v)+fold*edge*(.57+.43*sin(pi*v))
                row.append(self.g.vert(q,scaled(col,.60+.49*v+.093*edge),((.05+.90*u)*self.ratio,.05+.90*v)))
            rows.append(row)
        self.g.grid(rows,self.m)

    def pine(self):
        r=self.r;g=self.g
        def heart(z):
            return V((.064*sin(z*.38),.027*sin(z*.71),z))
        profile=[(heart(h),w) for h,w in [(0,.281),(.32,.223),(1.9,.179),(3.8,.159),
             (6.7,.125),(8.7,.098),(10.8,.073),(12.75,.041),(14.47,.017),(14.92,.007)]]
        self.trunk(profile,9,'684734')
        # Eight whorls, each made of distinct drooping boughs. Irregular azimuth, length,
        # pitch and secondary sprays prevent stacked cone silhouettes when instanced.
        tiers=[(3.94,2.88,1.85,13),(5.28,3.08,1.94,13),(6.66,2.90,1.95,12),
               (8.11,2.54,1.76,12),(9.49,2.23,1.42,11),(10.98,1.80,1.29,10),
               (12.36,1.39,1.02,9),(13.75,.84,.75,8)]
        for level,(h,reach,fall,count) in enumerate(tiers):
            offset=r.random()*TAU
            for j in range(count):
                a=offset+TAU*(j+r.uniform(-.176,.176))/count
                toward=ray(a);across=ray(a+pi*.5)
                z=h+r.uniform(-.43,.44)*(1-level/14)
                base=heart(z)
                span=reach*r.uniform(.80,1.076)
                drop=fall*r.uniform(.72,1.172)
                tip=base+span*toward-drop*Z+across*r.uniform(-.16,.16)
                col=scaled(r.choice(['245339','2b5d41','356647','315940','2e6647','37683d']),
                           r.uniform(.84,1.18)*(.88+level*.047))
                self.spray(base,tip,across*span*.938,-Z*span*.133,col,3,-Z*fall*.197)
                for sg in (-1,1):
                    start=base.lerp(tip,r.uniform(.17,.38))-Z*.14
                    end=base.lerp(tip,r.uniform(.64,.91))+sg*across*span*.243-Z*(drop*r.uniform(.29,.55))
                    self.spray(start,end,across*span*.452+toward*sg*.175,-Z*.147,
                               scaled(col,r.uniform(.76,1.16)))
                # Hanging fans support the silhouette at eye level and at grazing angles.
                p=base.lerp(tip,.37)
                self.spray(p+Z*.12,tip-Z*.251,toward*.27+Z*span*.43,across*.113,scaled(col,.85))
        for j in range(11):
            theta=j*2.39996
            h=13.51+(j%4)*.24
            self.spray(heart(h),heart(14.98)-Z*(.09*(j%5))+ray(theta)*(.108+.1*(j%3)),
                       ray(theta+pi*.5)*.63,ray(theta)*.104,'497947')

    def crown(self,c,sz,base):
        """Four interlocking tufts, each made of thirteen separate leaf sprays."""
        r=self.r
        sx,sy,sz=sz
        phase=r.uniform(0,TAU)
        def offset(a,h,z):
            return V((sx*cos(a)*h,sy*sin(a)*h,sz*z))
        for k in range(4):
            a=phase+k*TAU/3
            hub=c+offset(a,.43 if k<3 else .04,r.uniform(-.22,.05) if k<3 else .39)
            shade=r.uniform(.87,1.08)*(1.13 if k==3 else .95)
            for j in range(13):
                theta=a+j*2.399963+r.uniform(-.23,.23)
                h=(j+.5)/6.5-1
                d=offset(theta,sqrt(1-h*h),h)
                # Cross the hub with the broadest part of each spray. Lower tips droop.
                origin=hub-d*.33
                tip=hub+d*r.uniform(.65,.94)-Z*sz*(.065 if k==3 else .129)
                across=offset(theta+pi*.5,1,0)
                tilt=r.uniform(-.82,.82)
                width=(across*cos(tilt)+offset(theta,-h,sqrt(1-h*h))*sin(tilt))*r.uniform(.68,.95)
                tone=scaled(base,shade*r.uniform(.83,1.17))
                rows=[]
                for v,pt in ((0,origin),(1,tip)):
                    rows.append([self.g.vert(pt+width*(u-.5),scaled(tone,.68+.37*v+.15*h),
                                             texuv(u,v)) for u in (0,1)])
                self.g.grid(rows,self.m)

    def deciduous(self,bush):
        g=self.g;r=self.r
        if bush:
            g.rod((0,0,0),(0,0,.109),.052,.041,self.m,6,'513820')
            for i in range(5):
                a=i*2.39996
                c=ray(a)*(.64 if i else .015)+Z*(.75 if i else .921)
                c.y*=.728
                g.rod((0,0,.066),c,.031,.013,self.m,5,'563e25',False)
                self.crown(c,(.714,.639,.444 if i else .523),r.choice(['4e7d33','677e33','40692d','548435']))
            return
        profile=[(V(p),rad) for p,rad in [((0,0,0),.221),((.021,0,.446),.177),
              ((.093,.006,1.64),.151),((.058,-.026,2.98),.129),((-.109,.018,4.34),.101),
              ((.123,.042,5.97),.089),((.26,-.107,7.75),.069),((.209,.112,9.57),.042),
              ((-.026,.085,11.56),.015)]]
        self.trunk(profile,9,'e1d7c2')
        def section(h):
            for (a,ra),(b,rb) in zip(profile,profile[1:]):
                if a.z<=h<=b.z:
                    t=(h-a.z)/(b.z-a.z)
                    return a.lerp(b,t),mix(ra,rb,t)
            return profile[-1]
        # Dark lenticels at irregular heights; each follows the local bark radius.
        for i in range(48):
            z=r.uniform(.18,6.99)
            c,rad=section(z)
            a=r.uniform(0,TAU); w=r.uniform(.18,1.15);h=r.uniform(.009,.032)
            row=[]
            for j in range(3):
                p=c+ray(a+(j-1)*w*.57)*(rad+.002)
                row.append([p+Z*dz*h*(1 if j==1 else .37) for dz in (-1,1)])
            g.patch(row,self.m,c=r.choice(['403d37','544d46','746452','706e65']))
        # Continuous ascending branch forks carry overlapping, asymmetric leaf masses.
        for i in range(15):
            v=i/14
            a=i*2.39996+r.uniform(-.22,.22)
            height=4.51+6.87*v+r.uniform(-.295,.285)
            start,rad=section(height-mix(2.11,1.33,v))
            reach=(1.74+1.22*sin(v*pi))*(1-.85*v**4)*r.uniform(.73,1.08)
            centre=V((0,0,height))+ray(a)*reach
            elbow=start.lerp(centre,.54)+ray(a+.5*pi)*r.uniform(-.32,.32)-Z*.043
            g.rod(start,elbow,rad*.477,rad*.279,self.m,5,'b4a38e',False)
            g.rod(elbow,centre,rad*.287,.014,self.m,5,'8c806a',False)
            g.rod(elbow,centre+ray(a+.5*pi)*.60-Z*.281,rad*.209,.009,self.m,4,'7e725e',False)
            sz=r.uniform(1.13,1.54)
            tone=scaled(r.choice(['618833','698d35','7e9d3c','669638','669342','5c822e']),
                         r.uniform(.78,1.10)*(.85+v*.25))
            self.crown(centre,(sz,sz*r.uniform(.82,1.14),sz*r.uniform(.885,1.099)),tone)

def build(key):
    fresh()
    if key in SIGNS:g=Sign(key).g
    elif key=='traffic_cone':g=traffic_cone()
    elif key=='delineator_post':g=delineator()
    else:g=Grove(key).g
    ob=g.make(key)
    if key in SIGNS:
        ink=[f for f in ob.data.polygons if f.center.y>.027]
        assert ink and all(f.normal.y>.99 for f in ink), (key,[tuple(f.normal) for f in ink])
    result=export(PROPS/(key+'.glb'),HEIGHTS[key],LIMITS.get(key))
    prims=result['meshes'][0]['primitives']
    assert all('COLOR_0' in p['attributes'] for p in prims)
    if key in LIMITS:
        assert len(prims)==1 and 'TEXCOORD_0' in prims[0]['attributes']
        m=result['materials'][prims[0]['material']]
        assert m['alphaMode']=='MASK' and m['doubleSided']
        assert 'baseColorTexture' in m['pbrMetallicRoughness']
        assert len(result['images'])==1 and 'bufferView' in result['images'][0]
        print('Verified packed MASK, one primitive:',key,flush=True)

def showcase():
    fresh()
    scene,cam=stage()
    # Inspection scale only. Trees are 1:4 so every sign can be read in the same frame.
    poses={'sign_narrow_right':(-3.574,-.11,1.),'sign_narrow_left':(-2.347,-.11,1.),
          'sign_speed_120':(-1.205,-.11,1.),'sign_chevron':(-.234,-.11,1.),
          'delineator_post':(.332,.40,1.),'traffic_cone':(-.761,.776,1.),
          'tree_pine':(1.395,-.58,.25),'tree_birch':(3.162,-.66,.25),
          'bush_alpine':(2.216,.55,.53)}
    for k,(x,y,sca) in poses.items():
        root=load(PROPS/(k+'.glb'))
        root.location=(-x,y,0.);root.scale=(sca,)*3
        if k=='traffic_cone':root.rotation_euler.z=.223
        if k=='delineator_post':root.rotation_euler.z=.307
    look(cam,(0,16.7,4.48),(0,0,1.702),ortho=8.936)
    light('Sunlit left',(4.1,3.9,7.2),(0,0,1.1),1580,4.41,3.31,(1,.93,.838))
    light('Soft fill',(-4.5,4.27,5.2),(-.5,0,.73),726,5.,3.41,(.85,.94,1))
    light('Tree line rim',(-3.47,-3.58,5.48),(-2,0,1.4),1490,3.7,2.48,(1.,.958,.804))
    render(scene,'props_showcase')

if __name__=='__main__':
    for key in HEIGHTS:
        group='trees' if key in LIMITS else 'signs'
        if not args or 'export' in args or group in args or key in args:build(key)
    if not args or 'render' in args:showcase()
