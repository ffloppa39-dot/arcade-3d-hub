"""KAIKO-9 | Fauna, hand-lofted in metres. Run with Blender 4.5 LTS in background.

Blender --background --factory-startup --python-exit-code 1 --python blender/build_fauna.py
After '--', use --models-only or --shots front profile showcase to limit the work.
The in-memory meshes have no modifiers, negative scales or external texture dependencies.
"""
import argparse
import fcntl
import json
import random
import struct
import sys
from math import sin, cos, sqrt, pi, tau, exp
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector as V

HERE = Path(__file__).resolve().parent
MODELS = HERE.parent / 'public' / 'assets' / 'models'
RENDERS = HERE / 'renders'
O, X, Y, Z = V((0, 0, 0)), V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
MAT = {}
PIVOTS = {}
S = bpy.context.scene


def lerp(a, b, t):
    return a + (b - a) * t


def sat(t):
    return min(1., max(0., t))


def ss(t):
    t = sat(t)
    return t*t*(3-2*t)


def bell(t, c, w):
    return exp(-((t-c) / w)**2)


def rgb(s):
    # Palette swatches are sRGB. Vertex pigments and the Principled sockets are linear.
    if isinstance(s, str):
        n = int(s, 16)
        return V([(((n >> i) & 255)/255.) ** 2.2 for i in (16, 8, 0)])
    return V(s)


def color(a, b, t):
    return lerp(rgb(a), rgb(b), sat(t))


def spline(points, t):
    """Cardinal spline through a small set of sculpting landmarks."""
    k = len(points) - 1
    t = sat(t)*k
    i = min(k - 1, int(t))
    f = t-i
    p, q = points[i], points[i+1]
    l = points[i-1] if i else 2*p-q
    r = points[i+2] if i < k-1 else 2*q-p
    return p + .5*f*(q-l + f*(2*l-5*p+4*q-r + f*(3*(p-q)+r-l)))


def curve(*points):
    rows = [V(v) for v in points]
    return lambda t: spline(rows, t)


def unit(v):
    return v.normalized()


def skin_maps():
    """A seamless, packed normal map. Raised dermal denticles over two scales of pores."""
    n = 512
    y, x = np.mgrid[0:n, 0:n].astype(float)/n
    rng = np.random.default_rng(982088)
    f = np.fft.fftfreq(n)*n
    freq = f[:, None]**2 + f[None, :]**2

    def field(detail):
        a = np.fft.fft2(rng.standard_normal((n, n)))
        v = np.fft.ifft2(a * np.exp(-freq / detail**2)).real
        return v / v.std()

    low, mid, small, dust = (field(k) for k in (4, 18, 60, 175))
    u = 22*x + low*.34 + mid*.12
    v = 31*y + mid*.2 + small*.05
    # Warped nearest-neighbour field with interlocking, overlapping plates.
    seeds = rng.uniform(-.25, .25, (31, 22, 2))
    near = np.full_like(x, 8.)
    second = near.copy()
    for j in (-1, 0, 1):
        for i in (-1, 0, 1):
            a = np.floor(u).astype(int)+i
            b = np.floor(v).astype(int)+j
            d = seeds[b % 31, a % 22]
            dist = np.hypot((u-a-.5-d[:, :, 0]), (v-b-.5-d[:, :, 1])*.86)
            second = np.minimum(second, np.maximum(near, dist))
            near = np.minimum(near, dist)
    plates = np.tanh((second-near)*7) - .64*near
    h = .48*plates + mid*.5 + small*.19 + dust*.053 + .08*np.sin(tau*(6*u+mid))
    h -= .3*np.maximum(0, dust-1.75)
    nm = np.stack([np.roll(h, 1, a)-np.roll(h, -1, a) for a in (1, 0)] +
                  [np.full_like(h, 1.25)], axis=2)
    nm /= np.linalg.norm(nm, axis=2, keepdims=True)
    rgba = np.ones((n, n, 4), dtype=np.float32)
    rgba[:, :, :3] = nm*.5+.5
    im = bpy.data.images.new('Hadal_Denticles', n, n, alpha=False)
    im.colorspace_settings.name = 'Non-Color'
    im.pixels.foreach_set(rgba.ravel())
    im.pack()

    # Branching pale abrasion on plate edges, oil-dark hollows and mottled chromatophores.
    pigment = (.772 + .105*low + .068*mid + .049*small + .039*dust
               + .205*(plates-.5) + .102*np.exp(-((second-near-.13)/.057)**2))
    pigment -= .192*np.maximum(dust-1.26,0)
    pigment += .136*np.maximum(mid+.64*small-1.24,0)
    tone = np.clip(pigment,.20,1.)
    rgba[:, :, 0] = np.clip(tone - .069*mid,0.,1.)
    rgba[:, :, 1] = tone
    rgba[:, :, 2] = np.clip(tone + .063*low,0.,1.)
    # Large-scale pigment is lower frequency than the dermal relief. Box-filter before packing.
    rgba = rgba.reshape(n//2,2,n//2,2,4).mean(axis=(1,3))
    albedo = bpy.data.images.new('Hadal_Mottle',n//2,n//2,alpha=False)
    albedo.colorspace_settings.name = 'sRGB'
    albedo.pixels.foreach_set(rgba.ravel())
    albedo.pack()
    return im, albedo


def material(key, name, rough=.4, metal=0., glow=None, alpha=1., coat=0., normal=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = False
    nt = m.node_tree
    p = nt.nodes.get('Principled BSDF')
    c = nt.nodes.new('ShaderNodeVertexColor')
    c.layer_name = 'Pigment'
    c.location = (-700, 240)
    nt.links.new(c.outputs['Color'], p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    p.inputs['Coat Weight'].default_value = coat
    p.inputs['Coat Roughness'].default_value = .18
    if alpha < 1:
        m.surface_render_method = 'BLENDED'
        p.inputs['Alpha'].default_value = alpha
    if key in ('jelly','enamel','oral'):
        p.inputs['Subsurface Weight'].default_value = .13 if key!='enamel' else .078
        p.inputs['Subsurface Scale'].default_value = .062 if key!='enamel' else .018
    if glow:
        p.inputs['Emission Color'].default_value = (*rgb(glow[0]), 1)
        p.inputs['Emission Strength'].default_value = glow[1]
    if normal:
        im = nt.nodes.new('ShaderNodeTexImage')
        im.location = (-960, -220)
        im.image = normal[0]
        patina = nt.nodes.new('ShaderNodeTexImage')
        patina.location = (-980, 590)
        patina.image = normal[1]
        mix = nt.nodes.new('ShaderNodeMixRGB')
        mix.blend_type = 'MULTIPLY'
        mix.inputs[0].default_value = 1.
        mix.location = (-460,340)
        nt.links.new(patina.outputs['Color'],mix.inputs[1])
        nt.links.new(c.outputs['Color'],mix.inputs[2])
        nt.links.new(mix.outputs['Color'],p.inputs['Base Color'])
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nm.location = (-590, -205)
        nm.inputs['Strength'].default_value = .85
        nt.links.new(im.outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], p.inputs['Normal'])
    MAT[key] = m
    return m


def palette():
    leather = skin_maps()
    material('hide', 'Mat_DermalArmor', .415, .12, coat=.24, normal=leather)
    material('bone', 'Mat_Scutum', .34, .16, coat=.24, normal=leather)
    material('mouth', 'Mat_BranchialFlesh', .457, coat=.066)
    material('enamel', 'Mat_OpalNeedles', .25, .06, coat=.23)
    material('eye', 'Mat_AbyssalVitrum', .135, .12, coat=.68)
    material('iris', 'Mat_PaleTapetum', .21, .15, ('9bffe4', .48), coat=.56)
    material('fin', 'Mat_SmokedMembrane', .32, .17, alpha=.71, coat=.25)
    material('cyan', 'Mat_Biolum_Body', .24, .1, ('25d9f3', 2.03))
    material('ember', 'Mat_Biolum_Copper', .23, .13, ('ff923b', 2.5))
    material('esca', 'Mat_Biolum_Lure', .18, .04, ('56faff', 6.7), coat=.39)
    material('yolk', 'Mat_EscaHeart', .19, .1, ('ff9e36', 4.7))
    material('jelly', 'Mat_JellyBell', .28, .12, ('872675', .285), alpha=.345, coat=.42)
    material('vein', 'Mat_JellyMeridian', .26, .09, ('ff477c', 1.61), alpha=.79)
    material('corona', 'Mat_JellyCorona', .27, .09, ('42d9ff', 1.56), alpha=.76)
    material('oral', 'Mat_OralVeil', .32, .08, ('ed4675', .34), alpha=.51)
    material('tendril', 'Mat_JellyTentacle', .31, .09, ('69ceff', .66), alpha=.798)
    material('fish', 'Mat_LanternIridescence', .245, .36, coat=.41)
    material('lamp', 'Mat_FishBiolum', .23, .05, ('39efff', 2.85))


class Skin:
    """One indexed, vertex-painted mesh per logical joint, sharing points along each loft."""
    def __init__(self):
        self.v, self.c, self.uv, self.faces, self.fm = [], [], [], [], []

    @property
    def tris(self):
        return sum(len(f)-2 for f in self.faces)

    def point(self, p, c, uv=(0, 0)):
        self.v.append(V(p))
        # Reserve one step at 10-bit quantization so Draco roundoff never sends
        # the glTF COLOR_0 primaries past 1. Emissive radiance lives in the material.
        self.c.append((*[min(.999, sat(k)) for k in rgb(c)], 1.))
        self.uv.append(uv)
        return len(self.v)-1

    def face(self, m, vs, rev=False):
        self.faces.append(vs[::-1] if rev else vs)
        self.fm.append(m)

    def bridge(self, a, b, m, closed=True, rev=False):
        n = max(len(a), len(b))
        for j in range(n if closed else n-1):
            k = (j+1) % n
            if len(a) == 1:
                f = (a[0], b[k], b[j])
            elif len(b) == 1:
                f = (a[j], a[k], b[0])
            else:
                f = (a[j], a[k], b[k], b[j])
            self.face(m, f, rev)

    def grid(self, m, rows, cols, fn, closed=True, rev=False, uv=None):
        last = None
        for i in range(rows+1):
            t = i/rows
            row = []
            for j in range(cols+(not closed)):
                u = j/cols
                p, c = fn(t, u)
                row.append(self.point(p, c, (u, t) if uv is None else uv(t, u, p)))
            if last is not None:
                self.bridge(last, row, m, closed, rev)
            last = row

    def tube(self, m, path, radius, tint, steps=10, sides=6, orient=Z, squash=1.,
             end=True, start=False, uvscale=1., curl=0.):
        """Parallel-transport an elliptic section along a spine, allowing taper and torsion."""
        normal = V(orient)
        last = None
        length = 0
        for i in range(steps+1):
            t = i/steps
            pos = V(path(t))
            tangent = unit(V(path(min(t+.001, 1.)))-V(path(max(0., t-.001))))
            normal -= tangent*normal.dot(tangent)
            if normal.length < .001:
                normal = tangent.orthogonal()
            normal.normalize()
            bi = tangent.cross(normal)
            r = radius(t) if callable(radius) else radius
            if last is not None:
                length += (pos-before).length
            ring = []
            pole = (end and i == steps) or (start and i == 0)
            for j in range(1 if pole else sides):
                a = tau*j/sides + curl*t
                p = pos if pole else pos+(cos(a)*normal+squash*sin(a)*bi)*r
                c = tint(t, a) if callable(tint) else tint
                ring.append(self.point(p, c, (j/sides*uvscale, length*.5)))
            if last is not None:
                self.bridge(last, ring, m)
            last, before = ring, pos

    def lens(self, m, center, axis_x, axis_y, axis_z, tint, n=9, k=5, dist=None):
        """Organic lens or light organ with a deformable equator and independent poles."""
        last = None
        for i in range(k+1):
            v = i/k
            a = pi*(v-.5)
            ring = []
            for j in range(n if 0 < i < k else 1):
                b = tau*j/n
                dr = dist(a, b) if dist else 1
                pos = center + axis_z*sin(a) + (cos(b)*axis_x+sin(b)*axis_y)*cos(a)*dr
                c = tint(a, b) if callable(tint) else tint
                ring.append(self.point(pos, c, (j/n, v)))
            if last is not None:
                self.bridge(last, ring, m, rev=axis_x.cross(axis_y).dot(axis_z) < 0.)
            last = ring

    def build(self, name, root=None, pivot=O, first=None):
        mesh = bpy.data.meshes.new(name+'_Skin')
        mesh.from_pydata([tuple(p-pivot) for p in self.v], [], self.faces)
        keys = list(dict.fromkeys(self.fm))
        if first is not None:
            keys.remove(first)
            keys.insert(0, first)
        for k in keys:
            mesh.materials.append(MAT[k])
        mesh.polygons.foreach_set('material_index', [keys.index(m) for m in self.fm])
        mesh.polygons.foreach_set('use_smooth', [True]*len(self.fm))
        pigment = mesh.color_attributes.new(name='Pigment', type='FLOAT_COLOR', domain='POINT')
        pigment.data.foreach_set('color', np.asarray(self.c, dtype=np.float32).ravel())
        if 'hide' in keys or 'bone' in keys:
            layer = mesh.uv_layers.new(name='Dermis')
            # Do not stretch the tile across a closed ring's seam.
            uv = []
            for face in self.faces:
                coords = [self.uv[i] for i in face]
                if max(u for u, _ in coords)-min(u for u, _ in coords) > .66:
                    right = max(u for u, _ in coords)
                    coords = [(u+round(right-u) if right-u>.66 else u, v) for u, v in coords]
                uv.extend(coords)
            layer.data.foreach_set('uv', np.asarray(uv, dtype=np.float32).ravel())
        mesh.update()
        mesh.calc_loop_triangles()
        assert len(mesh.loop_triangles) == self.tris, name
        assert all(tri.area > 1.e-12 for tri in mesh.loop_triangles), 'Collapsed face: '+name
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.parent = root
        obj.location = pivot - PIVOTS.get(root, O)
        PIVOTS[obj] = V(pivot)
        print('  %-18s %6d triangles  %5d points' % (name, self.tris, len(self.v)))
        return obj


def root(name, pos=O, parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = pos - PIVOTS.get(parent, O)
    PIVOTS[obj] = V(pos)
    return obj

# ----- Lophiiformes. theta is measured from the dorsal seam, looking down the spine. -----

def lip(a, lower=False):
    s, c = sin(a), cos(a)
    h = max(c, 0.)
    if lower:
        return V((s*(1.74+.44*h), -4.42-3.312665*h,
                  -.63-1.23*h+.58*h**6+.019*cos(a*14)))
    return V((s*(1.74+.42*h), -4.42-3.245*h-.10*min(0, c),
              -.63+1.44*h**1.23+1.09*min(0, c)+.024*cos(16*a)*h))


def skull(t, a):
    s, c = sin(a), cos(a)
    h, b = max(0, c), min(0, c)
    # The first section is the rictus. Its planes roll into the flanks and dorsal vault.
    rows = [lip(a),
            V((s*(1.975+.38*h), -4.32-2.95*h, -.52+1.965*h+1.52*b)),
            V((s*(2.165+.3*h), -4.17-2.26*h, -.28+2.28*h+1.97*b)),
            V((s*(2.26+.22*h), -3.97-1.33*h, .05+2.35*h+2.28*b)),
            V((s*(2.265+.09*h), -3.63-.59*h, .13+2.24*c)),
            V((s*2.18, -3.20, .13+2.09*c))]
    p = spline(rows, t)
    # Sunken sockets, a cleft snout and knuckled operculum.
    hollow = -.205*bell(abs(a), .795, .205)*bell(t, .355, .158)
    relief = (.042*cos(15*a + 1.6*cos(6*t)) + .028*cos(23*a-4*t)
              + .041*cos(8*a-2.2*t) - .044*bell(a, 0., .082))*sin(pi*t)
    p += V((s, -.69*h, c)) * (hollow + relief)
    return p


# Cross-section data at 1 m intervals, starting 3.2 m forward of the origin.
SPINE = [V(row) for row in [
    (0, .13, 2.18, 2.09), (0, .125, 2.015, 1.915), (.024, .13, 1.74, 1.682),
    (.067, .12, 1.43, 1.44), (.125, .07, 1.185, 1.22), (.165, -.045, .965, 1.04),
    (.145, -.195, .765, .839), (.02, -.30, .56, .626), (-.16, -.285, .37, .43),
    (-.255, -.16, .205, .298), (-.18, .025, .095, .245)]]


def base(y):
    x, z, _, _ = spline(SPINE, (y+3.2)/10)
    return V((x, y, z))


def trunk(y, a, expand=1.):
    x, z, w, h = spline(SPINE, (y+3.2)/10)
    t = ss((y+3.2)/.7)
    d = 1 + t*(.018*cos(10*a+.7*y)+.009*sin(17*a-1.14*y)
               + .024*cos(6*a-.11*y)+.012*cos(8*y+5*cos(a)))
    return V((x+w*expand*d*sin(a)*(1+.055*t*cos(a)), y, z+h*expand*d*cos(a)))


def flank(t, a):
    return skull(t, a) if t < 1 else trunk((t-1)*4.-3.2, a)


def on(func, v, a, lift=0, frame=False):
    pos = func(v, a)
    if not frame and not lift:
        return pos
    across = unit(func(v, a+.002)-func(v, a-.002))
    down = unit(func(v+.002, a)-func(v-.002, a))
    normal = unit(across.cross(down))
    if frame:
        return pos+normal*lift, normal, down, unit(down.cross(normal))
    return pos+normal*lift


def pigmentation(p, a):
    x,y,z = p
    tide = .45*sin(y*2.1+4*z+sin(17*x)) + .23*cos(13*y+8*z) + .32*sin(14*a+4*x)
    under = ss((-cos(a)-.15+.13*tide)/.86)
    c = color('182131', '3d5966', .39+.46*tide+.2*sin(a*7+.74*y))
    c = lerp(c, color('534455', '967470', .49+.4*tide), under*.72)
    return c*(.91+.17*sin(40*a+2*y+sin(z)))


def body_skin(main, mid, fin):
    # Unbroken skull/shoulder loft. The seam is shared by the final skull and first trunk row.
    last = None
    for i in range(32):
        row = []
        for j in range(48):
            a = tau*(j/48-.5)
            if i <= 16:
                t = i/16
                p = skull(t, a)
                c = pigmentation(p, a)*(.39+.61*ss(t*4.))
                c *= 1-.78*bell(abs(a), .793, .247)*bell(t, .355, .19)
            else:
                y = -3.2+4.04*(i-16)/13
                p = trunk(y, a, [1, .91, .69][max(0, i-29)])
                c = pigmentation(p, a)
            row.append(main.point(p, c, (j/48*5., (i/16*2.1 if i <= 16 else 2.1+(y+3.2)*.42))))
        if last:
            main.bridge(last, row, 'hide')
        last = row

    for mesh, y0, y1, steps, count in ((mid, .14, 5.46, 20, 32), (fin, 4.66, 6.25, 8, 18)):
        def section(t, u):
            y = lerp(y0, y1, t)
            a = (u-.5)*tau
            scale = min(.61+.39*ss(t*(9 if mesh == mid else 4)), 1.)
            scale *= 1-.73*ss((t-.90)/.10) if mesh == mid else 1-.87*ss((t-.61)/.39)
            p = trunk(y, a, scale)
            return p, pigmentation(p, a)
        mesh.grid('hide', steps, count, section,
                  uv=lambda t, u, p: (u*(3. if mesh == mid else 1.), p.y*.42))


def jaw_pivot():
    return V((0, -4.42, -.63))


def mandibles(body, jaw):
    rand = random.Random(712)
    # Pleated, concave palate in the shadow of the tooth bed.
    def palate(t, u):
        a = tau*(u-.5)
        p = lip(a)
        q = V((.335*sin(a), -3.39, -.58+.32*cos(a)))
        p = lerp(p, q, t**.85)
        p.z += .42*max(cos(a), -.5)*sin(pi*t) - .06*sin(pi*t)*cos(20*a)
        p.y += .04*cos(15*pi*t+.6*sin(6*a))*sin(pi*t)
        return p, color('773943', '230c1c', ss(t*1.73))*(.68+.29*cos(20*a))
    body.grid('mouth', 9, 40, palate, rev=True)
    body.lens('mouth', V((0, -3.30, -.57)), X*.52, Y*.18, Z*.47, '0d0614', 10, 4)
    # Mandibular floor curls from the inner surface around the chin, then under the hyoid.
    def lower_floor(t, u):
        a = pi*(u-.5)
        p = lip(a, True)
        target = V((1.52*sin(a), -4.12-.2*cos(a), -.64-1.19*cos(a)))
        p = lerp(p, target, t)
        p.x *= 1.-.29*sin(t*pi)
        p.z -= (.19+.32*cos(a))*sin(pi*t)
        return p, color('745362', '392030', t)*(.78+.18*sin(16*a))
    jaw.grid('mouth', 5, 28, lower_floor, closed=False)
    def chin(t, u):
        a = pi*(u-.5)
        p = lip(a, True)
        p.z -= .18
        target = V((1.45*sin(a), -3.98, -.95-1.14*cos(a)))
        p = lerp(p, target, t)
        p.x *= 1-.06*sin(pi*t)
        p.z -= (.225+.485*cos(a))*(sin(pi*t)**.7)+.042*cos(20*a)*sin(pi*t)
        return p, color('3f3643', '8c736e', .52+.3*sin(14*a+.5*t))*(.78+.18*cos(17*t+a))
    jaw.grid('hide', 7, 32, chin, closed=False, rev=True, uv=lambda t,u,p:(u*4, t*1.6))

    for low, mesh in ((False, body), (True, jaw)):
        direction = 1 if low else -1
        def rim(t):
            a = (t-.5)*pi
            return lip(a, low) - Z*direction*(.09 if not low else .20)
        def rad(t):
            return ((.27+.055*cos(5*pi*t)) if low else .162) * (1+.08*cos(22*t*pi))
        mesh.tube('hide', rim, rad, lambda t,a: color('292336','867178',.42+.37*cos(a*2+.5*t)),
                  40, 9, Z, .78, end=False)
        mesh.tube('mouth', lambda t: lip((t-.5)*pi,low)+direction*Z*.017,
                  lambda t:.091+.021*sin(t*73), lambda t,a:color('472532','aa605a',.58+.3*sin(a*3+5*t)),
                  40, 6, end=False)
        for side in (-1, 1):
            def bone(t):
                a = side*(.03+t*1.54)
                return rim(.5+a/pi) + V((sin(a),-cos(a),.25*direction))*(rad(.5+a/pi)*.7)
            mesh.tube('bone', bone, lambda t: (.13 if low else .073)*(.64+.35*sin(pi*t)),
                      lambda t,a: color('493d4b','a48e79',.41+.48*cos(2*a)), 19, 6, Z, .85)
    # A ridged tongue and lateral folds. It stays with the mandible through its strike.
    jaw.lens('mouth', V((0,-5.46,-1.76)), X*1.11, Y*1.47, Z*.36,
             lambda a,b: color('391b30','873649',.45+.31*cos(12*b)), 16, 7,
             lambda a,b: .9+.08*sin(3*b)+.055*cos(10*b))
    for side in (-1,1):
        for i in range(2):
            w = .28+i*.29
            jaw.tube('mouth', curve((side*w*.25,-6.86,-1.67), (side*w,-6.19,-1.48),
                     (side*w*1.2,-5.42,-1.42), (side*w*.51,-4.29,-1.52)),
                     .076, '773448', 7, 5, start=True)
    # Wound enamel, staggered secondary combs and the largest symphyseal sabres.
    for low, mesh in ((False,body), (True,jaw)):
        sign = (1 if low else -1)
        for inner in (False, True):
            count = (27 if inner else 36)+(1 if low else 0)
            for j in range(count):
                a = 2.90*((j+.5+rand.uniform(-.14,.14))/count-.5)
                inward = V((-sin(a), cos(a), 0))
                root = lip(a, low)+inward*(.224 if inner else -.026)
                root.z -= sign*(.095 if inner else .045)
                f = cos(a)
                scale = (.44+.58*f)*(.57 if inner else 1.)
                size = (.40+.49*rand.random())*scale
                if not inner and (j%4 == (2 if low else 1) or j in (7,count-8)):
                    size = (.85+.52*f)*scale
                if low and not inner and j in (11, count-12):
                    root -= inward*.135
                    size = 1.64
                if not low and j in (9, count-10) and not inner:
                    size = 1.47
                r0 = (.038+.043*size)*(.76 if inner else 1.)
                slant = X*rand.uniform(-.106,.106)
                def fang(t):
                    return (root + size*(Z*(sign*t) + inward*(.43*t*t-.215*t)
                            + Y*(.16*t**3) + slant*t) + X*(.016*sin(pi*t*2+j)*sin(pi*t)))
                mesh.tube('enamel', fang, lambda t: r0*(1-t)**.92,
                          lambda t,q:color('895550','e9f7dd',ss(t*2.55+.21))*(.87+.13*cos(q)),
                          3 if inner else 5, 4 if inner else 6, Y)
    # Chin barbels.
    for side in (-1,1):
        for k in range(2):
            p = lip(side*(.35+.21*k), True) - .26*Z
            path = curve(p, p+V((side*.045,.075,-.36)), p+V((side*.14,.29,-.68)),
                         p+V((side*.18,.86+.36*k,-.98+.19*k)),
                         p+V((side*.29,1.29+.48*k,-.87+.18*k)))
            jaw.tube('bone', path, lambda t:.068*(1-t)**.66+.006,
                     lambda t,q:color('715c63','2a4252',t), 11, 5, X)
            jaw.lens('ember', path(.95), X*.024, Y*.053, Z*.022, 'ffb667', 5, 3)


def face_anatomy(body):
    for side in (-1, 1):
        c = skull(.342, side*.796)+V((side*.077,-.083,-.023))
        n = unit(V((.79*side,-.61,.156)))
        e1 = unit(Z.cross(n))
        e2 = n.cross(e1)
        # The black sclera sits deep behind a projecting orbital arch. The iris is a curved
        # annulus, leaving the central knife-shaped pupil open to the black cornea below.
        body.lens('eye', c, e1*.376, e2*.327, n*.307,
                  lambda a,b: color('030610', '304350', .21+.2*cos(7*b+a)), 16, 9)
        def iris(t, u):
            a = tau*u
            radx, rady = lerp(.046,.188,t), lerp(.141,.176,t)
            x, y = cos(a)*radx, sin(a)*rady
            d = .307*sqrt(max(.01, 1-(x/.376)**2-(y/.327)**2))
            return (c+e1*x+e2*y+n*(d+.014),
                    color('2b656c','e6f6ba',.19+.45*sin(11*a)+.54*t))
        body.grid('iris', 3, 20, iris, rev=True)
        def limbus(t,u):
            a = u*tau
            dx,dy = cos(a)*(.189+.019*t),sin(a)*(.176+.018*t)
            out = .307*sqrt(1-(dx/.376)**2-(dy/.327)**2)+.014
            return c+e1*dx+e2*dy+n*out,color('e1b270','214b56',.58+.36*sin(a))
        body.grid('eye',2,20,limbus,rev=True)
        body.lens('esca', c+e1*.077+e2*.099+n*.307,
                  e1*.031, e2*.018, n*.013, 'baffff', 6, 3)
        for upper in (0, 1):
            def brow(t):
                a = pi*t
                return (c+e1*(cos(a)*.41) + e2*((1 if upper else -1)*sin(a)*.331
                       +.141*side*cos(a)) + n*(.022+.109*sin(a)))
            body.tube('bone', brow, lambda t: .047+(.131 if upper else .042)*sin(pi*t),
                      lambda t,a: color('202436','706469', .47+.33*cos(a)), 11, 6, n, 1.2)
        for i in range(3):
            # Each ridge grows out of the lacrimal bone and rolls into a recurved crest.
            def ridge(t):
                a = side*(.49-.17*i + (.51-.086*i)*t - .135*sin(t*5.14+i))
                return (on(flank, .161+.088*i+t*(.544+.06*i), a, .013+.068*sin(pi*t))
                        + V((side*(.28-.04*i), .63, .68-.19*i))*ss((t-.48)/.52))
            body.tube('bone', ridge, lambda t:.014+(.216-.053*i)*sin(pi*t)**.71,
                      lambda t,a: color('1d2534','806f66',.27+.26*cos(a*2)+.37*t),
                      13, 7, Z, 1.08, start=True)
        # Ventral cheek ridge and slit nostril.
        body.tube('bone', lambda t:on(flank,.143+.88*t,side*(1.13+.20*t+.065*sin(8*t)), .036),
                  lambda t: .13*sin(pi*t)**.56, '435057', 13, 6, Z, 1.25, start=True)
        p, n, d, b = on(flank, .152, side*.374, .019, True)
        body.lens('eye', p, d*.148, b*.059, n*.032, '140f1d', 8, 4)
        # Overlapping gill covers. Pigmented tissue recedes between the raised outer edges.
        for j in range(4):
            def gill(t, offset=0):
                a = side*(.92+t*1.29+.044*j)
                v = .70+.143*j+.177*sin(t*pi)+offset
                return on(flank, v, a, (.047+.042*sin(t*pi)) if not offset else .008)
            body.tube('mouth', lambda t:gill(t,.043), lambda t:.082*sin(pi*t)**.64,
                      lambda t,a:color('1c1529','b54c48',.48+.35*sin(31*t)), 10, 5, Y, .68, start=True)
            body.tube('bone', gill, lambda t:(.154-.014*j)*sin(pi*t)**.51,
                      lambda t,a:color('233247','576674',.42+.3*cos(2*a)+.22*sin(t*17)),
                      11, 6, Y, .84, start=True)
            body.tube('ember', lambda t:gill(.23+.42*t,.043)+V((side*.063, .016, .006)),
                      lambda t:.019*sin(pi*t)**.51,'ffa485',6,4,Y,1.,start=True)
    # A healed rake mark crosses the left cheek. Narrow, uneven lines follow the loft surface.
    for s, t0, a0, count in ((1,.48,.985,3), (-1,.67,.55,2), (1,1.43,1.57,2)):
        for k in range(count):
            def scar(t,u):
                v = t0+.074*k+(.238-.04*k)*t+.005*sin(25*t+k)
                a = s*(a0+.53*t+.024*sin(12*t+k)+.054*(u-.5)*sin(pi*t))
                return on(flank,v,a,.032+.027*sin(pi*u)), color('37263c','c18b83',sin(pi*u))
            body.grid('bone', 10, 2, scar, closed=False)


def dermal_armor(body, mid):
    """Overlapping leaf-shaped scutes. Each root follows the surface and the tip peels away."""
    rand = random.Random(91912)
    for side in (-1,1):
        for group, name, start, count, pitch, angle, size in (
                (body,'operculum',.31, 8,.084,1.425,.72),
                (body,'cheek',.505, 6,.072,.804,1.15),
                (body,'shoulder',1.067,10,.086,.782,1.07),
                (mid,'peduncle',2.091,8,.112,.805,.77)):
            for j in range(count):
                t0 = start+pitch*(j+rand.uniform(-.124,.124))
                a0 = side*(angle+.051*sin(j*1.26)+rand.uniform(-.024,.024))
                sz = size*rand.uniform(.8,1.16)
                base_pt,n,d,b = on(flank,t0,a0,-.028,True)
                def leaf(t,u):
                    w = sz*.119*(.82+.06*cos(5*t))*(1-t**1.7)
                    halfwidth = w*(u*2-1)
                    keel = sz*(.065+.074*sin(pi*t))*sin(pi*u)**.67
                    height = keel + (.082+.104*(name=='cheek'))*sz*t*t
                    p = base_pt+d*(.454*t*sz)+b*(halfwidth-.065*t*side)+n*height
                    c = color('192333','748385',.089+.34*sin(pi*u)+.31*t+.075*sin(4*j))
                    return p,c
                # A single tip keeps the two lateral facets continuous at the apex.
                rows = []
                for i in range(4):
                    row=[]
                    for k in range(5):
                        p,c=leaf(i/4,k/4)
                        row.append(group.point(p,c,(k*.16,i*.16)))
                    if rows:
                        group.bridge(rows[-1],row,'bone',closed=False)
                    rows.append(row)
                p,c=leaf(1.,.5)
                group.bridge(rows[-1],[group.point(p,c,(.32,.64))],'bone',closed=False)
        # Bristled sensory pit just aft of the orbit.
        for j in range(6):
            t = .45+.076*j
            a = side*(.625+.08*sin(j*.63))
            p,n,d,b = on(flank,t,a,.018,True)
            h = .186+.142*sin(pi*j/6)
            body.tube('bone',lambda f:p+d*(.43*f)+n*(h*f-.023)+b*(side*.058*f*f),
                       lambda f:.091*(1-f)**.93,lambda f,u:color('373547','978476',f),4,5,b)


def lateral_line(stripes, mid, fin):
    # One continuous lateral-line design, split at the caudal pivots with tapered terminals.
    for side in (1,-1):
        for mesh, start, stop, count in ((stripes,.58,1.993,18), (mid,2.016,3.048,12),
                                         (fin,3.07,3.291,3)):
            def angle(v):
                return side*(1.265+.126*sin(v*5.4)+.049*cos(10*v))
            def line(t, u):
                v = lerp(start, stop, t)
                a = angle(v) + side*(u-.5)*(.033+.034*sin(v*21)**2)*(.125+.875*sin(pi*t)**.26)
                return on(flank,v,a,.041), color('1b8096','72f9ff',.61+.33*sin(v*19))
            mesh.grid('cyan', count*2, 1, line, closed=False)
            for j in range(count):
                v = lerp(start, stop, (j+.5)/count)
                a = angle(v)
                sz = (.05+.033*(j%3==1)+.017*cos(28*v))*(1. if mesh==stripes else .67)
                for k in (0, 1):
                    b = a+side*((-.16+.05*sin(v*9)) if k==0 else (.23+.09*sin(7*v)))
                    p,n,d,r = on(flank,v,b,.045 if v<1.5 else .028,True)
                    if k:
                        sz *= .55
                    mesh.lens('ember' if k and j%3==0 else 'cyan', p, d*sz*1.44,
                              r*sz*.81, n*sz*.59, 'a4fcff' if not k else 'ffba80',
                              8 if not k else 6, 2)
        for j in range(8):
            t = j/7
            p,n,d,r = on(flank,.205+.48*t,side*(1.003+.056*sin(pi*t)),.051,True)
            stripes.lens('cyan',p,d*.057,r*.031,n*.034,'4ceee7',5,3)


def sail(mesh, span, rays, scale=1., steps=5, light=False, hue=0):
    """Ruled membranes with a corrugated cross-section and individual tapered lepidotrichia."""
    def film(t,u):
        p = span(t,u)
        c = color('183143' if not hue else '382947', '54a2ad' if not hue else 'ab6476',
                  .18+.58*t+.24*cos(u*tau*rays)+.083*sin(51*u+8*t))
        return p,c
    mesh.grid('fin', steps, rays*3, film, closed=False)
    for j in range(rays+1):
        def path(t):
            return span(t,j/rays)
        mesh.tube('bone', path, lambda t: scale*(.066 if j==0 else .041)*(1.-.92*t)**.74,
                  lambda t,a: color('253143','6c9192',.38+.41*t+.2*cos(a)),
                  steps, 5 if j==0 else 4, X)
    if light:
        mesh.tube('cyan', lambda t:span(.96,t),lambda t:.014*scale*(.3+sin(pi*t)),
                  '4fd2dc',rays*3,3,X,start=True)


def fins(body, mid, tip):
    for s in (-1, 1):
        def pectoral(t,u):
            # An elongated sickle with a forked, silk-thin web aft.
            root = V((s*(1.88-.21*u), -3.13+1.64*u, -.21-.95*u))
            edge = V((s*(4.29-1.96*u**1.45), .19+1.09*sin(3.7*u)-.22*u,
                      -1.37-.96*sin(u*2.7)+.31*u))
            w = sin(8*pi*u)**2
            p = lerp(root,edge,t*(1-.086*w*t**3))
            p += V((s*(.32+.08*cos(16*pi*u)), -.34, .27+.31*cos(4*u)))*sin(t*pi)
            p.z += .065*cos(16*pi*u+t)*t
            return p
        sail(body, pectoral, 8, 1.24, 6)
        def pelvic(t,u):
            a = V((s*(.75-.33*u), .98+.77*u, -.84-.16*u))
            b = V((s*(1.48-.81*u), 3.28-.51*u, -1.44-.44*sin(3*u)))
            return lerp(a,b,t*(1-.085*sin(4*pi*u)**2*t)) + Z*.09*cos(pi*8*u)*sin(t*pi)
        sail(mid, pelvic, 4, .71, 4, hue=1)
    for mesh, y0, y1, rays, height, sign in ((body,-3.51,.43,11,1.23,1),
                                             (mid,.61,4.51,9,1.0,1), (mid,2.15,4.98,6,.62,-1)):
        def dorsal(t,u):
            y = lerp(y0,y1,u)
            h = height*(.34+.86*bell(u,.29,.36)+.085*sin(35*u))
            c = trunk(max(-3.2,y), 0. if sign>0 else pi)
            c.y = y
            c.z -= sign*(.13 if mesh==body else .09)
            f = t*(1-.225*sin(rays*pi*u)**2*t**2)
            return c+V((.19*sin(3.6*u+2*t)+.061*cos(tau*rays*u),
                        (.83+.41*sin(3*u))*t**.58,sign*h*(1.22-.26*t)))*f
        sail(mesh,dorsal,rays,.96,5,False,sign < 0)
    def caudal(t,u):
        v = 2*u-1
        a = V((-.234,5.54+.25*(1.-abs(v)),-.17+.26*v))
        b = V((-.08+.31*sin(v*3+.1), 7.03+.945*abs(v)**1.42-.025*v,
               -.245+1.89*v+.143*cos(4.4*v)))
        p = lerp(a,b,t*(1-.071*sin(14*pi*u)**2*t*t))
        p.x += (.32*sin(2.7*u)+.064*cos(28*pi*u))*sin(t*pi)
        p.z += .41*v*sin(pi*t)
        p.y -= .29*abs(v)*sin(pi*t)
        return p
    sail(tip,caudal,14,1.05,6,True)


def fishing_rod(parent):
    stalk, lamp = Skin(), Skin()
    origin = on(flank,.42,0,-.16)
    rod = curve(origin, (0,-6.08,2.88),(.045,-6.30,3.68),(.09,-6.91,4.21),
                (.124,-7.53,4.04),(.11,-7.804,3.41),(.079,-7.7733,2.99))
    stalk.tube('bone', rod, lambda t:.052+.137*(1-t)**3+.021*cos(5*pi*t)**4,
               lambda t,a:color('263041','706b69',.43+.27*cos(3*a)+.16*cos(60*t)),32,8,X,end=False)
    for s in (-1,1):
        stalk.tube('cyan',lambda t:rod(.056+.93*t)+s*X*(.051+.128*(1-t)**3),
                   lambda t:.012+.006*sin(pi*t),'69e1eb',21,3,X,start=True)
    base_lamp = rod(1.)
    center = base_lamp + V((0,.02,-.272))
    lamp.lens('esca',center,X*.21,Y*.205,Z*.305,
              lambda a,b:color('246d96','c4ffff',.52+.39*cos(4*b)),
              14,8,lambda a,b:1.-.17*sin(a)+.038*cos(7*b))
    lamp.lens('yolk',center-.237*Z,X*.156,Y*.154,Z*.154,'ffb555',10,6,
              lambda a,b:1-.18*sin(a))
    for i in range(7):
        q = tau*i/7
        def petal(t):
            a = q+t*.97
            return center+(X*cos(a)+Y*sin(a))*(.04+.195*sin(t*2.33))+Z*(.31-.49*t)
        lamp.tube('bone',petal,lambda t:.052*(1-t)**.66+.005,
                  lambda t,a:color('282636','ac7250',t),7,5,X)
    for s in (-1,1):
        filament = curve(center-Z*.31, center+V((.102*s, .012,-.455)),
                         center+V((.1*s,.052,-.593)), center+V((.047*s,.084,-.73)))
        lamp.tube('yolk',filament,lambda t:.015*(1-t)**.55,'ffb076',7,4,X)
    node = stalk.build('LureStalk',parent,origin)
    lamp.build('LureBulb',node,base_lamp,first='esca')


def leviathan():
    print('HADAL ANGLER')
    main, jaw, mid, tail, stripes = [Skin() for _ in range(5)]
    body_skin(main,mid,tail)
    mandibles(main,jaw)
    face_anatomy(main)
    dermal_armor(main,mid)
    lateral_line(stripes,mid,tail)
    fins(main,mid,tail)
    rig = root('LeviathanRoot')
    main.build('BodyMain',rig)
    jaw.build('JawLower',rig,jaw_pivot())
    handle = mid.build('TailMid',rig,base(.765))
    tail.build('TailFin',handle,base(5.03))
    stripes.build('BiolumStripes',rig,first='cyan')
    fishing_rod(rig)
    return rig


# ----- Delivery. No lights, material assets or other species are included by accident. -----

def export_model(rig, filename, lo, hi, size):
    path = MODELS / (filename+'.glb')
    bpy.ops.object.select_all(action='DESELECT')
    for obj in [rig] + list(rig.children_recursive):
        obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.context.view_layer.update()
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format='GLB', export_yup=True, use_selection=True,
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6,
        export_draco_position_quantization=15, export_draco_normal_quantization=11,
        export_draco_texcoord_quantization=13, export_draco_color_quantization=10,
        export_vertex_color='ACTIVE', export_all_vertex_colors=False,
        export_animations=False, export_cameras=False, export_lights=False)
    glb = path.read_bytes()
    assert glb[:4] == b'glTF' and len(glb) == struct.unpack_from('<I',glb,8)[0]
    data = json.loads(glb[20:20+struct.unpack_from('<I',glb,12)[0]])
    assert all('uri' not in image for image in data.get('images', []))
    prims = [p for mesh in data['meshes'] for p in mesh['primitives']]
    assert all('KHR_draco_mesh_compression' in p['extensions'] for p in prims)
    assert all('COLOR_0' in p['attributes'] for p in prims)
    tris = sum(data['accessors'][p['indices']]['count']//3 for p in prims)
    print('GLB', filename, tris, 'triangles', len(glb), 'bytes', len(prims), 'primitives', flush=True)
    assert lo <= tris <= hi and len(glb) < size
    nd = data['nodes']
    by_name = {node['name']: node for node in nd}
    exported = {o.name for o in [rig] + list(rig.children_recursive)}
    assert set(by_name) == exported
    materials = {m['name']:m for m in data['materials']}
    if filename == 'leviathan_angler':
        assert {'Mat_Biolum_Lure','Mat_Biolum_Body'} <= set(materials)
        plate = materials['Mat_DermalArmor']
        assert 'normalTexture' in plate and 'baseColorTexture' in plate['pbrMetallicRoughness']
        for parent,child in (('LureStalk','LureBulb'),('TailMid','TailFin')):
            assert nd.index(by_name[child]) in by_name[parent]['children']
    elif filename == 'jellyfish_giant':
        assert {'Mat_JellyBell','Mat_JellyTentacle'} <= set(materials)
        assert materials['Mat_JellyBell']['alphaMode'] == 'BLEND'
    else:
        assert 'Mat_FishBiolum' in materials and len(prims) == 2
    positions = []
    def visit(i, offset):
        node = nd[i]
        assert set(node).isdisjoint(('matrix','rotation','scale'))
        p = offset + V(node.get('translation',[0,0,0]))
        print('  pivot', node.get('name'), tuple(round(v,5) for v in p))
        if 'mesh' in node:
            for prim in data['meshes'][node['mesh']]['primitives']:
                att = data['accessors'][prim['attributes']['POSITION']]
                positions.extend([tuple(p+V(att[k])) for k in ('min','max')])
        for child in node.get('children',[]):
            visit(child,p)
    for i in data['scenes'][data.get('scene',0)]['nodes']:
        visit(i,O)
    bounds = np.array([np.min(positions,axis=0),np.max(positions,axis=0)])
    print('  bounds', *bounds,flush=True)
    if filename == 'jellyfish_giant':
        assert np.allclose(bounds[:,1],[-2.75,2.75],atol=.02)
    else:
        reach = 8.0 if filename == 'leviathan_angler' else .375
        assert np.allclose(bounds[:,2],[-reach,reach],atol=.001)


# ----- The abyssal inspection stage, excluded from export. -----

def suspended_silt(w, h, shot):
    """Backscatter, veiled shafts of light and out-of-focus marine snow behind the subject."""
    rng = np.random.default_rng(30171+len(shot))
    y,x = np.mgrid[0:h,0:w].astype(np.float32)
    x, y = x/w, y/h
    src = .70 if shot!='showcase' else .34
    sky = np.exp(-((x-src+.24*(1.-y))/.50)**2-((y-1.18)/.84)**2)
    caustics = np.zeros_like(x)
    for i in range(32):
        u = (x-src+.28*(1.-y))/(1.85-y)
        caustics += np.cos((18+11*i)*u + rng.uniform(0,tau)) / (3.6+i*.53)
    caustics = 1. + .215*caustics
    cloud = .925+.034*np.sin(18*x+7*y)+.031*np.sin(13*y-21*x+.8*np.sin(8*y))
    sky *= caustics*cloud
    buf = np.empty((h,w,4),dtype=np.float32)
    buf[:,:,:3] = np.array([.0014,.0034,.0092])+sky[:,:,None]*np.array([.0031,.039,.072])
    buf[:,:,:3] += np.exp(-((x-.04)/.48)**2-((y-.36)/.45)**2)[:,:,None]*[.0029,.010,.020]
    for _ in range(2100):
        a,b = rng.integers(0,w), rng.integers(0,h)
        big = rng.random()**7
        r = (.38+big*1.95)*w/1280
        weight = rng.uniform(.03,.50)**2*(.24+.76*sky[b,a])/(.63+r*.5)
        rad = int(3*r+2)
        l,k = max(0,a-rad),min(w,a+rad+1)
        m,n = max(0,b-rad),min(h,b+rad+1)
        v,u = np.mgrid[m:n,l:k]
        f = np.exp(-(((v-b)/r)**2+((u-a)/(r*1.13))**2))
        buf[m:n,l:k,:3] += f[:,:,None]*weight*np.array([.53,.84,1.])
    buf[:,:,3] = 1.
    image = bpy.data.images.new('Bathypelagic '+shot,w,h,alpha=True,float_buffer=True)
    image.colorspace_settings.name = 'Non-Color'
    image.pixels.foreach_set(buf.ravel())
    return image


def compositor(shot, w, h):
    S.use_nodes = True
    nt = S.node_tree
    nt.nodes.clear()
    beauty = nt.nodes.new('CompositorNodeRLayers')
    img = nt.nodes.new('CompositorNodeImage')
    img.image = suspended_silt(w,h,shot)
    merge = nt.nodes.new('CompositorNodeAlphaOver')
    nt.links.new(img.outputs['Image'],merge.inputs[1])
    nt.links.new(beauty.outputs['Image'],merge.inputs[2])
    last = merge
    for size, threshold, strength in [(.38,1.13,.59),(.76,1.7,.36)]:
        glow = nt.nodes.new('CompositorNodeGlare')
        glow.glare_type = 'FOG_GLOW'
        glow.quality = 'HIGH'
        glow.inputs['Threshold'].default_value = threshold
        glow.inputs['Size'].default_value = size
        glow.inputs['Strength'].default_value = strength
        nt.links.new(last.outputs['Image'],glow.inputs['Image'])
        last = glow
    nt.links.new(last.outputs['Image'],nt.nodes.new('CompositorNodeComposite').inputs['Image'])


def light(name, pos, tint, power, radius, target=None):
    data = bpy.data.lights.new(name,type='POINT' if target is None else 'AREA')
    obj = bpy.data.objects.new(name,data)
    bpy.context.collection.objects.link(obj)
    obj.location = pos
    data.energy = power
    data.color = rgb(tint)
    if target is not None:
        obj.rotation_euler = (V(target)-V(pos)).to_track_quat('-Z','Y').to_euler()
        data.shape, data.size = 'DISK',radius
    else:
        data.shadow_soft_size = radius
    return obj


def setup_camera(pos, aim, fit=None, lens=50., roll=0.):
    data = bpy.data.cameras.new('Inspection')
    data.sensor_width = 36.
    data.lens = lens
    cam = bpy.data.objects.new('Inspection', data)
    bpy.context.collection.objects.link(cam)
    S.camera = cam
    cam.location = pos
    cam.rotation_euler = (V(aim)-V(pos)).to_track_quat('-Z','Y').to_euler()
    cam.rotation_euler.rotate_axis('Z', roll)
    bpy.context.view_layer.update()
    if fit:
        xy = []
        for obj in fit.children_recursive:
            if obj.type != 'MESH':
                continue
            mat = cam.matrix_world.inverted() @ obj.matrix_world
            for vert in obj.data.vertices:
                p = mat @ vert.co
                xy.append((-p.x/p.z,-p.y/p.z))
        lo, hi = np.min(xy,axis=0), np.max(xy,axis=0)
        size = hi-lo
        data.lens = min(.906*36/size[0],.895*20.25/size[1])
        data.shift_x, data.shift_y = (hi+lo)*.5*data.lens/36.
    return cam


def studio(front):
    light('Blue hour', (3.7,-6.8,9.4),'a6e6ff',1230,5.25,(.2,-3.1,.8))
    light('Ice rim', (-4.2,1.1,5.7),'29cfff',2600,4.2,(0,-1.,.8))
    light('Caudal edge', (-2.4,6.2,2.6),'6ee1ff',900,2.3,(.1,4,0))
    light('Copper rim',(-3.2,-6.,-1.7),'ff785d',362,2.65,(0,-4.75,-1.6))
    light('Lower bounce',(4.,-3.5,-5.6),'598cd6',396,4.1,(.1,-3.,-.6))
    light('Lateral fill',(8,1.8,2.1),'80aecc',630,6.4,(.2,-2.,-.4))
    light('Jaw glint',(3.2,-10.,.2),'c3e4eb',269 if front else 139,2.7,(0,-6,-.6))
    light('Esca pool',(.15,-7.90,2.72),'40ebff',153,.57)
    light('Incandescence',(.16,-7.98,2.30),'ffab46',30,.22)


def inspect_shot(shot, angler, medusa=None, fish=None, proof=False):
    for item in list(bpy.context.scene.objects):
        if item.type in ('LIGHT', 'CAMERA') or item.get('shoal_copy'):
            bpy.data.objects.remove(item,do_unlink=True)
    for species in (angler,medusa,fish):
        if species is not None:
            for ob in [species]+list(species.children_recursive):
                ob.hide_render = species != angler
    angler.location = O
    angler.rotation_euler = (0,0,0)
    bpy.data.objects['JawLower'].rotation_euler.x = .203 if shot=='front' else .028
    bpy.data.objects['TailMid'].rotation_euler.z = -.35 if shot=='front' else .062
    bpy.data.objects['TailFin'].rotation_euler.z = -.42 if shot=='front' else -.105
    S.render.engine = 'CYCLES'
    S.cycles.device = 'CPU'
    S.cycles.samples = 5 if proof else 40
    S.cycles.use_denoising = True
    S.cycles.denoiser = 'OPENIMAGEDENOISE'
    S.cycles.use_adaptive_sampling = False
    S.cycles.max_bounces = 4
    S.cycles.diffuse_bounces = 2
    S.cycles.glossy_bounces = 2
    S.cycles.transparent_max_bounces = 10
    S.cycles.sample_clamp_indirect = 3.
    S.cycles.seed = 690
    w,h = (800,450) if proof else (1280,720)
    S.render.resolution_x, S.render.resolution_y, S.render.resolution_percentage = w,h,100
    S.render.image_settings.file_format = 'PNG'
    S.render.image_settings.color_mode = 'RGB'
    S.render.image_settings.color_depth = '8'
    S.render.film_transparent = True
    S.render.dither_intensity = 1.
    S.render.threads_mode = 'FIXED'
    S.render.threads = 6
    S.view_settings.view_transform = 'AgX'
    S.view_settings.look = 'AgX - Medium High Contrast'
    S.world = bpy.data.worlds.new('Blue water')
    S.world.use_nodes = True
    S.world.node_tree.nodes['Background'].inputs[0].default_value = (.02,.045,.092,1.)
    S.world.node_tree.nodes['Background'].inputs[1].default_value = .29
    if shot=='front':
        studio(True)
        setup_camera((10.5,-13.8,-.87), (0,-2.25,.4), angler,roll=-.31)
    elif shot=='profile':
        studio(False)
        setup_camera((29.,-1.,.36), (0,0,.47), angler)
    else:
        showcase(angler,medusa,fish)
    compositor(shot,w,h)
    filename = {'front':'leviathan_front34','profile':'leviathan_profile','showcase':'fauna_showcase'}[shot]
    S.render.filepath = str(RENDERS/(filename+'.png'))
    print('Waiting for render lock:',shot,flush=True)
    with (HERE/'.render.lock').open('a+b') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        try:
            bpy.ops.render.render(write_still=True)
        finally:
            fcntl.flock(lock,fcntl.LOCK_UN)
    with Path(S.render.filepath).open('rb') as png:
        header = png.read(24)
        assert header[:8] == b'\x89PNG\r\n\x1a\n' and struct.unpack_from('>II',header,16)==(w,h)
    print('Rendered',S.render.filepath,flush=True)


# ----- Crown jelly. All flutes, lappets and trailing fibres share the same cyclic phase. -----

DOME = [V(p) for p in ((.006,2.748),(.284,2.723),(.645,2.636),(.871,2.485),
                        (.976,2.314),(.962,2.227),(1.153,2.134),(1.296,1.952),
                        (1.357,1.721),(1.32,1.544),(1.348,1.442))]


def radial(a, r, z):
    return V((cos(a)*r,sin(a)*r,z))


def jelly_bell(t,a,dr=0.,dz=0.):
    r,z = spline(DOME,t)
    f = cos(16*a)
    r *= 1+(.018+.027*ss(3*t-1.5))*f+.024*sin(4*a+.64)
    z += .017*f*ss(t*6) + (.079*f+.054*sin(5*a)+.048*cos(a))*t**8
    z += .015*cos(8*a)*sin(pi*t)
    return radial(a+.06*sin(4.77*t)+.028*cos(a*4)*t, r+dr, z+dz)


def jellyfish():
    print('CORONATE MEDUSA')
    cap, tent = Skin(), Skin()
    def umbrella(t,u):
        a = tau*u
        p = jelly_bell(t,a)
        f = .21+.33*cos(16*a)+.52*bell(t,.5,.075)+.19*sin(5*a-6*t)
        return p, color('3d276b','ff649a',f)*(.70+.26*sin(8*a+13*t))
    cap.grid('jelly',15,96,umbrella,rev=True)
    # Close the tiny umbral apex with a single vertex.
    apex = cap.point(V((0,0,2.748)), 'f58daa')
    cap.bridge([apex],list(range(96)),'jelly',rev=True)
    def velum(t,u):
        a = u*tau
        p = jelly_bell(1,a,-.41*t,.018*sin(pi*t)+t*.116)
        return p, color('753993','03b3d3',t)
    cap.grid('jelly',2,96,velum,rev=True)
    for i in range(16):
        a = i*tau/16
        def rib(t):
            return jelly_bell(.032+.968*t, a+.045*sin(8*t)*sin(t*pi), .012, .013)
        cap.tube('vein' if i%2==0 else 'corona',rib,
                 lambda t: (.018 if i%2==0 else .013)*(.71+.76*sin(pi*t)+.62*bell(t,.46,.082)),
                 lambda t,b:color('96195e','ffa196',.53+.38*sin(8*t)),16,3,radial(a,1,0),.68,start=True)
        if i%2==0:
            # Horseshoe gonads suspended inside the translucent mesoglea.
            def petal(t):
                ang = a+.284*sin(t*tau)
                r = .461-.237*cos(t*tau)
                return radial(ang,r,2.116+.272*cos(t*tau)-.092*sin(pi*t))
            cap.tube('vein',petal,lambda t:.055+.033*sin(t*pi), 'ff8f9b',12,4,Z,.7,end=False)
        p = jelly_bell(.987,a+pi/16, .005,-.057)
        cap.lens('vein',p,radial(a,.054,0),radial(a+pi/2,.074,0),Z*.096,
                 'ff6390',6,3,lambda th,q:1.-.32*sin(th))
        for j in range(2):
            pos = jelly_bell(.67+j*.14,a+.122, .012)
            cap.lens('corona',pos,X*.023,Y*.024,Z*.033,'6fc0ff',4,2)
    for t,m,radius in ((1,'corona',.026),(.485,'vein',.018)):
        cap.tube(m,lambda u:jelly_bell(t,u*tau,.008),
                 lambda u:radius*(1.+.24*cos(16*tau*u)), 'f676ae',144 if t==1 else 80,3,Z,.92,end=False)
    # Vascular core and six broad, twisting oral veils. The undulation grows toward the hems.
    cap.lens('oral', V((0,0,1.834)), X*.573,Y*.541,Z*.567,
             lambda a,b:color('831543','f35b84',.51+.38*cos(8*b)),20,5,
             lambda a,b:1.+.133*cos(8*b)*cos(a))
    rand = random.Random(59091)
    for i in range(6):
        a = i*tau/6
        length = rand.uniform(2.23,3.18)
        def veil(t,u):
            ang = a+.87*t+.42*sin(6*t+a)
            w = .159*(.54+.76*sin(t*pi))*(1.-t**4)
            r = .376+.13*sin(8*t+2*a)+.114*t
            p = radial(ang,r,1.66-length*t)
            p += X*(.54*t**2)+Y*(.15*t+.066*sin(12*t+a))
            q = t*13+a+u*.92
            p += (radial(ang+q,w*(u-.50)*2,0)
                  +radial(ang+q+.8,.055*sin(t*25+2*u+a)*(1-t**4),.062*cos(t*14+u*2)))
            return p, color('9d2454','ff987f',.47+.3*cos(q*2)+.22*u)
        tent.grid('oral',32,4,veil,closed=False)
        tent.tube('vein',lambda t:veil(t,1.)[0],lambda t:.017*(1-.81*t),
                  'ff6c88',32,3,X)
    # Independent phase, length, torsion and drift keep all marginal filaments separated.
    for i in range(24):
        a = (i+.36)*tau/24
        start = jelly_bell(1,a,-.116,.092)
        end_z = -2.75 if i == 17 else rand.uniform(-2.686,-.76)
        drift, speed = rand.uniform(.57,1.09), rand.uniform(7.2,10.7)
        phase, width = rand.random()*tau, rand.uniform(.011,.026)
        def thread(t):
            k = a+.245*sin(speed*t*.63+phase)*t+.26*t
            flow = V((drift*t*t+.163*sin(8*t+phase)*t, .29*t*sin(5*t+a),0))
            wav = (.124*sin(speed*t+phase)+.10*sin(6*t+a))*sin(t*pi*.9)
            p = lerp(start,radial(k,1.16+.246*sin(4.2*t+a),end_z),t)
            return p+flow+radial(k+1.,wav,.051*sin(t*11+a)*sin(t*pi))
        tent.tube('tendril' if i%4 else 'vein', thread, lambda t:width*(1.-.82*t**1.4),
                  lambda t,q: color('4addff','c05b9b',.56+.31*cos(t*17+a)),22,3,X)
        if i%3==0:
            for t in (.12,.19,.28):
                tent.lens('corona',thread(t),X*.031,Y*.029,Z*.056,'90eaff',5,3,
                          lambda th,q:1.+.12*sin(th))
    rig = root('JellyRoot')
    cap.build('Bell',rig,1.51*Z,first='jelly')
    tent.build('Tentacles',rig,1.51*Z,first='tendril')
    return rig


# ----- Two material groups only: the school can use two InstancedMesh draws. -----

FISH_BODY = [V(a) for a in [
    (-.375,.003,.005,-.013),(-.349,.047,.053,-.008),(-.298,.077,.091,.002),
    (-.222,.086,.113,.002),(-.147,.083,.12,-.002),(-.037,.072,.115,-.002),
    (.059,.055,.082,.003),(.142,.033,.05,.009),(.207,.021,.026,.01),
    (.247,.008,.015,.016)]]


def minnow(t,a):
    y,w,h,z = spline(FISH_BODY,t)
    return V((w*sin(a)*(1.-.09*cos(a)),y,z+h*cos(a)))


def lanternfish():
    print('LANTERNFISH')
    fish = Skin()
    def body(t,u):
        a = tau*u
        p = minnow(t,a)
        q = .36-.49*cos(a)+.09*sin(t*44+4*a)
        c = color('061128','94afaf',q)
        c = lerp(c,rgb('1f6380'),.72*bell(cos(a),.22,.29))
        c *= .68+.24*cos(19*a+.54*sin(t*10))+.18*cos(27*t+a)
        return p,c
    fish.grid('fish',15,14,body)
    fish.bridge([fish.point(V((0,-.375,-.013)),'20303d')],list(range(14)),'fish')
    fish.bridge(list(range(210,224)),[fish.point(V((0,.25,.015)),'20303d')],'fish')
    for s in (-1,1):
        p = V((s*.07,-.292,.021))
        n = unit(V((s,-.29,.13)))
        d = unit(Z.cross(n))
        up = n.cross(d)
        fish.lens('fish',p,d*.048,up*.046,n*.029,
                  lambda a,b:color('142334','91d3da',ss(a*2+.11)),10,5)
        fish.lens('fish',p+n*.022,d*.033,up*.032,n*.017,'020918',9,4)
        fish.lens('lamp',p+n*.037+d*.012+up*.012,d*.008,up*.009,n*.005,'a2fffc',5,3)
        fish.tube('fish',lambda t:minnow(.009+.252*t,s*(1.84+.06*t))+X*s*.0018,
                  .0047,'0b0e22',6,4,X,start=True)
        fish.tube('fish',lambda t:minnow(.29+.085*sin(pi*t),s*(.86+t*1.71))+X*s*.001,
                  .0075,lambda t,a:color('172c3d','939076',.31+.31*sin(pi*t)),7,4,Y,start=True)
        def pec(t,u):
            p = V((s*.079,-.169+.057*u,-.009-.034*u))
            q = V((s*(.164-.042*u),.017-.028*u,-.052-.044*u))
            return lerp(p,q,t)+Z*.016*sin(t*pi)*cos(pi*u),color('12445a','617784',u)
        fish.grid('fish',3,4,pec,closed=False)
        for i in range(13):
            t = .298+.622*i/12
            a = s*(2.19-.76*(i/12)**2+.08*sin(8*t))
            p,n,d,b = on(minnow,t,a,.003,True)
            r = .0097 if i%3==0 else .0069
            fish.lens('lamp',p,d*r*1.31,b*r,n*r*.64,'4cffff',5,2)
        for i in range(4):
            t = .374+.085*i
            p,n,d,b = on(minnow,t,s*(1.29+.21*sin(6*t)),.003,True)
            fish.lens('lamp',p,d*.006,b*.005,n*.004,'4cffff',4,2)
    for sign in (1,-1):
        def dorsal(t,u):
            p = minnow((.39 if sign>0 else .61)+(.30 if sign>0 else .22)*u,
                       0 if sign>0 else pi)
            p.z -= sign*.009
            p += V((.007*sin(t*pi)*cos(tau*u*4),.09*t,
                   sign*(.089 if sign>0 else .054)*t*(1-u*.72)*(1-.18*sin(4*pi*u)**2)))
            return p,color('16223d','537d93',.39+t*.44+.17*cos(tau*4*u))
        fish.grid('fish',3,8,dorsal,closed=False)
    def caudal(t,u):
        v = 2*u-1
        p = V((0,.191+.011*abs(v),.01+.027*v))
        q = V((.019*sin(v*4),.306+.069*abs(v)**1.51,.009+.127*v))
        return (lerp(p,q,t)+X*.006*sin(t*pi)*cos(12*pi*u),
                color('18233f','629095',.35+.38*cos(12*pi*u)+.25*t))
    fish.grid('fish',4,12,caudal,closed=False)
    for k in range(5):
        fish.tube('fish',lambda t:caudal(t,k/4)[0],lambda t:.0038*(1.-.87*t),
                  '68909a',4,3,X)
    return fish.build('Lanternfish',first='fish')


def showcase(angler,medusa,fish):
    # Screen-left, a rising crown. Behind the shoal the angler edges into the light.
    setup_camera((0,-12,.06),(0,0,.06),lens=38.4)
    for item in medusa.children_recursive:
        item.hide_render = False
    medusa.location = (-2.86,.78,.122)
    medusa.rotation_euler = (.092,.121,-.415)
    angler.location = (8.72,4.92,-1.06)
    angler.rotation_euler = (0,0,-1.04)
    bpy.context.view_layer.update()
    esca = angler.matrix_world @ V((.079,-7.7733,2.72))
    light('Lure spill',esca,'4ff6ff',154,.46)
    light('Amber spark',esca-.405*Z,'ffa543',33,.15)
    light('Ice key',(-2.,-4.9,5.4),'8bdfff',797,4.1,(.2,0,0))
    light('Opercular sheen',(6.8,-3.9,3.4),'70bfff',639,3.2,(4,0,.1))
    light('Rose rim',(1.2,4.37,-2.9),'ff7659',305,3.65,(3.6,-.1,-1.4))
    light('Bell rim',(-4.2,2.9,2.3),'57e0ff',493,2.3,(-3.,0,1.68))
    light('Lantern pool',(-2.6,.5,2.07),'ff4773',5.9,.56)
    light('Blue scatter',(-3.1,-2.,-3.1),'439dff',167,3.,(-2,0,-.66))
    rand = random.Random(1850)
    school = [
        (-4.81,-.09,-2.22,.14),(-4.65,.25,-1.63,.21),(-4.06,-.67,-2.61,.13),
        (-3.39,-1.61,-1.52,.22),(-2.31,-1.86,-1.56,.17),(-1.56,-2.26,-2.1,.32),
        (-2.10,-.54,-.61,.31),(-1.19,-.68,-1.43,.52),(-.67,-1.43,-.77,.39),
        (-.48,-.05,-1.79,.41),(.15,-.83,-1.17,.62),(.09,.41,-.29,.42),
        (.68,-.61,-.52,.55),(.72,.63,.31,.69),(1.17,.25,.11,.90),
        (1.29,1.,.95,.68),(.41,1.1,1.18,.48),(-.16,2.23,.74,.49),
        (-.23,2.63,1.73,.47),(-.95,2.79,.08,.36),(-.94,3.24,1.27,.34),
        (-1.14,3.77,.72,.28),(-.55,4.1,2.3,.22),(.89,3.65,1.91,.19),
        (-1.39,3.06,2.59,.33)]
    for x,y,z,pitch in school:
        instance = fish.copy()
        instance.data = fish.data
        instance['shoal_copy'] = True
        bpy.context.collection.objects.link(instance)
        instance.hide_render = False
        instance.location = (x,y,z)
        instance.rotation_euler = (-pitch+rand.uniform(-.087,.10),rand.uniform(-.32,.31),
                                   pi/2+rand.uniform(-.54,.36))
        scale = rand.uniform(.66,1.06)*(.74 if y>1.2 else 1.0)
        instance.scale = (scale,)*3


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--models-only', action='store_true')
    parser.add_argument('--shots', nargs='+', choices=('front','profile','showcase'),
                        default=['front','profile','showcase'])
    parser.add_argument('--proof', action='store_true', help='Temporary 800px lighting check')
    parser.add_argument('--no-export',action='store_true',help='Only rebuild the inspection stage')
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete()
    MODELS.mkdir(exist_ok=True,parents=True)
    RENDERS.mkdir(exist_ok=True,parents=True)
    palette()
    angler, jelly, fish = leviathan(), jellyfish(), lanternfish()
    if not args.no_export:
        export_model(angler,'leviathan_angler',18000,32000,1500000)
        export_model(jelly,'jellyfish_giant',6000,14000,600000)
        export_model(fish,'abyss_fish',800,1800,120000)
    if not args.models_only:
        for name in args.shots:
            inspect_shot(name,angler,jelly,fish,args.proof)


if __name__ == '__main__':
    main()
