"""KAIKO-9 / environmental assets. Blender 4.5.9 LTS, no external art dependencies.

Blender --background --python blender/build_environment.py
    -- --models wreck vent beacon spire arch --no-render
    -- --renders wreck vent geology --no-export

Coordinates are metres, Blender XYZ (bow along -Y), with the lowest point baked
to Z=0. All five meshes are static. Runtime controls the named emission materials.
The three inspection sets, practical lights and atmospheric effects are render-only.
"""
import argparse
from contextlib import contextmanager
import fcntl
import json
from math import sin, cos, pi, tau, sqrt, atan2, exp, radians, floor
from pathlib import Path
from random import Random
import struct
import sys

import bpy
from mathutils import Vector, Matrix
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "public" / "assets" / "models"
RENDERS = ROOT / "blender" / "renders"
CONFIG = {
    "wreck": ("wreck_research_vessel", "Nereus_4", 22000, 38000, 2200000),
    "vent": ("hydrothermal_vent", "BlackSmoker", 6000, 14000, 900000),
    "beacon": ("blackbox_beacon", "DataCore", 4000, 10000, 450000),
    "spire": ("rock_spire", "BasaltSpire", 0, 2799, None),
    "arch": ("rock_arch", "BasaltArch", 0, 3999, None),
}
RENDER_NAMES = {
    "wreck": "wreck_hero34", "vent": "vent_blackbox_closeup", "geology": "geology_showcase",
}
V = Vector
X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
WHITE = (1., 1., 1.)


def lin(hex_rgb):
    """sRGB colour swatches for authored pigments, in linear light."""
    return tuple(((int(hex_rgb[i:i+2], 16) / 255 + .055) / 1.055) ** 2.4 for i in (0, 2, 4))


def fade(a, b, t):
    return tuple(x * (1-t) + y * t for x, y in zip(a, b))


def tint(c, k):
    return tuple(min(1., max(0., x*k)) for x in c)


def unit(v):
    return V(v).normalized()


def phase(t):
    return V((cos(t), sin(t), 0))


def limit(t, lo=0., hi=1.):
    return min(max(t, lo), hi)


def lerp(keys, t):
    for (a, v), (b, w) in zip(keys, keys[1:]):
        if t <= b:
            return v + (w - v) * limit((t-a)/(b-a))
    return keys[-1][1]


# --- Mip-friendly periodic material tiles. These images live only in the GLBs. ---

class Tile:
    def __init__(self, size, seed):
        self.n = size
        self.rng = np.random.default_rng(seed)
        self.v, self.u = np.indices((size, size), dtype=np.float32) / size

    def noise(self, nx, ny=None, u=None, v=None):
        ny = ny or nx
        a = self.rng.standard_normal((ny, nx))
        x, y = (self.u if u is None else u)*nx, (self.v if v is None else v)*ny
        i, j = np.floor(x).astype(int), np.floor(y).astype(int)
        x, y = x-i, y-j
        x, y = x*x*(3-2*x), y*y*(3-2*y)
        return ((1-y) * (a[j % ny, i % nx]*(1-x) + a[j % ny, (i+1) % nx]*x)
                + y * (a[(j+1) % ny, i % nx]*(1-x) + a[(j+1) % ny, (i+1) % nx]*x))

    def joints(self, count, u, v):
        # Difference between the nearest two distances to a jittered crystal lattice.
        cells = self.rng.uniform(.07, .93, (count, count, 2))
        x, y = u*count, v*count
        i, j = np.floor(x).astype(int), np.floor(y).astype(int)
        f1 = f2 = np.full_like(x, 10.)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                d = cells[(j+dy) % count, (i+dx) % count]
                dist = np.hypot(i+dx+d[:, :, 0]-x, j+dy+d[:, :, 1]-y)
                f2 = np.minimum(f2, np.maximum(f1, dist))
                f1 = np.minimum(f1, dist)
        return f2 - f1

    def make(self, kind):
        n, ns = self.n, self.noise
        fine = ns(n) * .6 + ns(n//2) * .4
        pits = ns(48) + ns(87)*.61 + fine*.45
        cloud = ns(5) + ns(11)*.67 + ns(24)*.45 + ns(43)*.28 + fine*.19
        if kind in ("basalt", "sulfide"):
            # Fine brittle fracture, accretion bands and a separate pitting scale.
            warp = .028*ns(4) + .009*ns(12) + .003*ns(31) + .0015*fine
            joint = self.joints(5 if kind == "basalt" else 8, self.u+warp, self.v+warp)
            fissure = np.exp(-joint*45.) * np.clip(1.25+.55*cloud, .12, 1.)
            trace = np.sin((self.v + warp)*tau*15 + cloud*1.1)
            beds = np.clip(3.8*(trace-.62), 0, 1)
            ash = np.clip((pits-1.35)*.92, 0, 1)
            h = .44*cloud + .19*pits + .105*fine - fissure*.65 - ash*.47 + beds*.14
            if kind == "sulfide":
                h += np.abs(ns(24, 4))*.7 - .46*ash
            value = (.61+.086*cloud+.061*pits+.049*fine-.31*fissure-.16*ash+.08*beds)
            oxide = np.clip(cloud-.8, 0, 1)
            albedo = np.stack((value+.08*oxide, value, value-.10*oxide), axis=-1)
            relief = 1.45
        else:
            # Gravity-aligned runoff, delaminated paint, thin scratches and grit.
            drag = ns(66, 4) + ns(145, 8)*.65 + ns(n, 26)*.38
            rough = cloud + drag*.41 + pits*.55
            scale = np.clip((rough-1.14)*2.8, 0, 1)
            edges = np.clip(1.-np.abs(rough-1.06)*5.5, 0, 1)
            scuffs = np.clip((np.abs(ns(n, 7))-1.68)*1.85, 0, 1)
            if kind == "enamel":
                base = .765+.044*fine+.035*drag+.042*cloud+.029*pits+.105*edges
                rust = np.clip(scale*.94+.09*scuffs, 0, 1)[..., None]
                albedo = base[..., None]*(1-rust) + rust*np.array([.67,.192,.056])
                h = .089*fine + .118*pits + .156*cloud - .29*scale - .095*scuffs
                relief = .92
            else:
                base = .86 + .031*fine + .02*cloud + .015*drag - .19*scuffs - .11*scale
                albedo = np.repeat(base[..., None], 3, axis=2)
                h = .12*fine + .04*drag - .21*scuffs
                relief = .42
        dx, dy = [(np.roll(h, 1, axis=k) - np.roll(h, -1, axis=k))*relief for k in (1, 0)]
        normal = np.stack((dx, dy, np.ones_like(dx)), axis=2)
        normal /= np.linalg.norm(normal, axis=2, keepdims=True)
        return (packed_image(kind+"_colour", albedo, False),
                packed_image(kind+"_relief", normal*.5 + .5, True))


def packed_image(name, rgb, data):
    n = len(rgb)
    img = bpy.data.images.new(name, width=n, height=n, alpha=False, is_data=data)
    img.colorspace_settings.name = "Non-Color" if data else "sRGB"
    values = np.ones((n, n, 4), dtype=np.float32)
    values[:, :, :3] = np.clip(rgb, .005, 1.)
    img.pixels.foreach_set(values.ravel())
    img.update()
    img.file_format = 'PNG'
    img.pack()
    return img


# name, metalness, roughness, optional tiling atlas, metres per repeat, normal strength
MATS = {
    "stone": ("Mat_Basalt", .035, .86, "basalt", 4.3, .87),
    "sulfide": ("Mat_Sulfide", .19, .77, "sulfide", 2.2, .92),
    "soot": ("Mat_VentSoot", .045, .94, "sulfide", 1.65, .76),
    "ventglow": ("Mat_VentGlow", .03, .61, None, 1., 0., (1., .055, .006), 6.8),
    "shell": ("Mat_WreckEnamel", .34, .72, "enamel", 4.1, .89),
    "iron": ("Mat_FerrousOxide", .51, .66, "enamel", 2.3, .72),
    "deck": ("Mat_SiltDeck", .17, .88, "basalt", 4.8, .5),
    "glass": ("Mat_WreckGlass", .52, .22, None, 1., 0.),
    "emergency": ("Mat_WreckEmergency", .2, .32, None, 1., 0., (1., .201, .025), 4.4),
    "core": ("Mat_RescueEnamel", .36, .37, "machined", .52, .45),
    "titanium": ("Mat_Titanium", .72, .32, "machined", .31, .46),
    "seal": ("Mat_Elastomer", .085, .63, "machined", .23, .64),
    "ink": ("Mat_Silkscreen", .12, .47, None, 1., 0.),
    "locator": ("Mat_BeaconGlow", .095, .19, None, 1., 0., (.001, .57, 1.), 3.25),
    "amber": ("Mat_BeaconAmber", .14, .21, None, 1., 0., (1., .205, .01), 4.0),
}
TILES, MATERIALS = {}, {}


def material(key):
    if key in MATERIALS:
        return MATERIALS[key]
    name, metal, rough, kind, _, strength, *glow = MATS[key]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = key not in ("shell", "iron", "glass", "deck")
    tree = mat.node_tree
    node, link = tree.nodes.new, tree.links.new
    bs = tree.nodes.get("Principled BSDF")
    bs.inputs['Metallic'].default_value = metal
    bs.inputs['Roughness'].default_value = rough
    vc = node("ShaderNodeVertexColor")
    vc.layer_name = "Pigment"
    vc.location = (-900, 300)
    if kind:
        if kind not in TILES:
            size, seed = {"basalt":(256,39), "sulfide":(256,50),
                          "enamel":(512,111), "machined":(128,72)}[kind]
            TILES[kind] = Tile(size, seed).make(kind)
        a, b = TILES[kind]
        tex, norm = node("ShaderNodeTexImage"), node("ShaderNodeTexImage")
        tex.location, norm.location = (-920, -10), (-920, -390)
        tex.image, norm.image = a, b
        mix = node("ShaderNodeMixRGB")
        mix.blend_type = 'MULTIPLY'
        mix.inputs[0].default_value = 1.
        mix.location = (-470, 260)
        link(tex.outputs["Color"], mix.inputs[1])
        link(vc.outputs["Color"], mix.inputs[2])
        link(mix.outputs[0], bs.inputs["Base Color"])
        nm = node("ShaderNodeNormalMap")
        nm.location = (-460, -270)
        nm.inputs["Strength"].default_value = strength
        link(norm.outputs["Color"], nm.inputs["Color"])
        link(nm.outputs["Normal"], bs.inputs["Normal"])
    else:
        link(vc.outputs["Color"], bs.inputs["Base Color"])
    if glow:
        bs.inputs["Emission Color"].default_value = (*glow[0], 1.)
        bs.inputs["Emission Strength"].default_value = glow[1]
    MATERIALS[key] = mat
    return mat


# --- Geometry workshop. Each complete prop is a single mesh at the origin. ---

class Mesh:
    def __init__(self):
        self.p, self.c, self.f, self.m, self.smooth = [], [], [], [], []
        self.transform = Matrix.Identity(4)

    @contextmanager
    def frame(self, transform):
        old = self.transform
        self.transform = old @ transform
        try:
            yield
        finally:
            self.transform = old

    def vert(self, point, color):
        self.p.append(self.transform @ V(point))
        self.c.append(color)
        return len(self.p)-1

    def face(self, f, mat, smooth=False):
        self.f.append(tuple(f))
        self.m.append(mat)
        self.smooth.append(smooth)

    def poly(self, points, color, mat, smooth=False):
        self.face([self.vert(p, color) for p in points], mat, smooth)

    def stitch(self, low, high, mat, smooth=False, closed=True, reverse=False):
        for i in range(len(low) if closed else len(low)-1):
            j = (i+1) % len(low)
            f = (low[i], low[j], high[j], high[i])
            self.face(f[::-1] if reverse else f, mat, smooth)

    @property
    def tris(self):
        return sum(len(x)-2 for x in self.f)

    def profile(self, origin, axis, profile, sides, color, mat, *,
                smooth=True, closed=False, caps=True, offset=0., reference=None):
        """Turn a polyline of (axial distance, radius [, colour]) around an axis."""
        d = unit(axis)
        rx = (V(reference) if reference is not None else (X if abs(d.x)<.88 else Y))
        rx = unit(rx - d*d.dot(rx))
        ry = d.cross(rx)
        spokes = [rx*cos(tau*i/sides+offset) + ry*sin(tau*i/sides+offset)
                  for i in range(sides)]
        rings = []
        for a, r, *pigment in profile:
            ctr = V(origin) + d*a
            rings.append([self.vert(ctr+v*r, pigment[0] if pigment else color) for v in spokes])
        for j in range(len(rings) if closed else len(rings)-1):
            self.stitch(rings[j], rings[(j+1) % len(rings)], mat, smooth)
        if caps and not closed:
            self.face(rings[0][::-1], mat)
            self.face(rings[-1], mat)

    def rod(self, a, b, r, color, mat="iron", n=8, caps=True, smooth=True):
        d = V(b)-V(a)
        if d.length > 1e-6:
            self.profile(a, d, [(0., r), (d.length, r)], n, color, mat,
                         smooth=smooth, caps=caps)

    def hose(self, path, radius, color, mat="iron", n=6, caps=False, smooth=True):
        # Parallel transport along the centreline keeps thin handrails and cables untwisted.
        points, radial, rings = list(map(V, path)), None, []
        for k, p in enumerate(points):
            direction = unit(points[min(len(points)-1,k+1)] - points[max(k-1,0)])
            if radial is None:
                radial = X if abs(direction.x)<.85 else Y
            radial = unit(radial-direction*direction.dot(radial))
            side = direction.cross(radial)
            r = radius[k] if isinstance(radius, (list, tuple)) else radius
            ring = [self.vert(p+r*(radial*cos(tau*i/n)+side*sin(tau*i/n)), color) for i in range(n)]
            if rings:
                self.stitch(rings[-1], ring, mat, smooth)
            rings.append(ring)
        if caps:
            self.face(rings[0][::-1], mat)
            self.face(rings[-1], mat)

    def prism(self, points, delta, color, mat):
        """Extrude a polygon whose winding is counterclockwise seen from the tip of delta."""
        a = [self.vert(p, color) for p in points]
        b = [self.vert(V(p)+V(delta), color) for p in points]
        self.face(a[::-1], mat)
        self.stitch(a, b, mat)
        self.face(b, mat)

    def rail(self, a, b, width, height, color, mat="iron", ref=Z):
        d = unit(V(b)-V(a))
        if abs(d.dot(ref))>.98:
            ref = Y
        e, f = unit(ref.cross(d)), None
        f = d.cross(e)
        self.prism([V(a)+e*width*i/2+f*height*j/2
                    for i,j in ((-1,-1), (1,-1), (1,1), (-1,1))], V(b)-V(a), color, mat)

    def finish(self, name, height=None, width=None, length=None, grounded=True):
        lo = V([min(p[i] for p in self.p) for i in range(3)])
        hi = V([max(p[i] for p in self.p) for i in range(3)])
        extent, mid = hi-lo, (hi+lo)*.5
        for p in self.p:
            p.z -= lo.z if grounded else 0.
            if height:
                p.z *= height/extent.z
            if width:
                p.x = (p.x-mid.x)*width/extent.x
            if length:
                p.y = (p.y-mid.y)*length/extent.y
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.p, [], self.f)
        keys = list(dict.fromkeys(self.m))
        for key in keys:
            mesh.materials.append(material(key))
        index = {key: i for i, key in enumerate(keys)}
        mesh.polygons.foreach_set("material_index", [index[k] for k in self.m])
        mesh.polygons.foreach_set("use_smooth", self.smooth)
        mesh.update()
        attr = mesh.color_attributes.new(name="Pigment", type='BYTE_COLOR', domain="POINT")
        colors = np.ones((len(self.p), 4), dtype=np.float32)
        colors[:, :3] = self.c
        attr.data.foreach_set('color', colors.ravel())
        mesh.color_attributes.active_color = attr
        layer = mesh.uv_layers.new(name="Surface")
        uv = np.zeros((len(mesh.loops), 2), dtype=np.float32)
        # Box projection in metres. Keep runoff vertical and strata horizontal.
        for face, mat in zip(mesh.polygons, self.m):
            n = face.normal
            ax = max(range(3), key=lambda k: abs(n[k]))
            u, v = ((1, 2), (0, 2), (0, 1))[ax]
            sign = -1 if (n[ax]<0) != (ax==1) else 1
            tile = MATS[mat][4]
            for k, i in zip(face.loop_indices, face.vertices):
                p = self.p[i]
                uv[k] = sign*p[u]/tile, p[v]/tile
        layer.data.foreach_set('uv', uv.ravel())
        mesh.calc_loop_triangles()
        assert len(mesh.loop_triangles) == self.tris
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        print(f"BUILT {name}: {self.tris:,} triangles, {len(keys)} materials", flush=True)
        return obj


def ring(m, point, axis, radius, bore, depth, col, mat, n=16, bevel=0., smooth=True):
    a, b = -depth*.5, depth*.5
    if bevel:
        t = min(bevel, (radius-bore)*.42, depth*.42)
        sec = [(a, radius-t), (a+t, radius), (b-t, radius), (b, radius-t),
               (b, bore+t), (b-t, bore), (a+t, bore), (a, bore+t)]
    else:
        sec = [(a, radius), (b, radius), (b, bore), (a, bore)]
    m.profile(point, axis, sec, n, col, mat, closed=True, smooth=smooth)


def sag(m, a, b, drop, thickness, col, n=7, drift=0.):
    m.hose([V(a).lerp(V(b), t/n) + V((drift, 0, -drop))*(4*t/n*(1-t/n))
            for t in range(n+1)], thickness, col, n=4)


# --- Submarine volcanics. All faces carry geological colour, including occluded toes. ---

BASALT = lin("506371")
PORPHYRY = lin("786e62")
SHALE = lin("334452")
CALCITE = lin("9eada6")


def volcanic_color(rng, t, angle, bed, wet, ash):
    rusty = .5+.5*sin(13*t+2.2*sin(3*angle + 6*t)+.29*angle)
    c = fade(SHALE, BASALT, limit(.28+.65*t+bed*.4))
    c = fade(c, PORPHYRY, rusty**3 * wet)
    c = fade(c, CALCITE, ash*limit(.2+bed)*rng.uniform(.1, .75))
    return tint(c, (.61+.5*t+.2*bed)*rng.uniform(.73, 1.28))


def pillar(m, rng, base, high, r, depth, lean, n, layers, *, crown=.44, ash=.45, wet=.28):
    """Columnar cooling joints with independently undercut, offset bedding planes."""
    angle = rng.uniform(0, tau)
    base = V(base)
    lean = V((*lean, 0))
    marks = [angle+tau*(i+rng.uniform(-.24,.24))/n for i in range(n)]
    flute = [rng.uniform(.76,1.16) * (1 if i % 4 else .89) for i in range(n)]
    bend = phase(angle+.6) * r*.26
    # Three courses per irregular bed: eroded interior, projecting lip, top shelf.
    spans = [rng.uniform(.42,1.84) for _ in range(layers)]
    beds, z = [(0., 1.14, -.26)], 0.
    for i, span in enumerate(spans):
        a = span/sum(spans)
        shoulder = rng.uniform(.94,1.18)
        beds.extend([(z+.63*a, shoulder*.88, -.28),
                     (z+.89*a, shoulder, .32),
                     (z+a, shoulder*rng.uniform(.74,.93), .53)])
        z += a
    last = None
    for j, (t, width, edge) in enumerate(beds):
        center = base + lean*(t**1.21) + bend*sin(t*pi) + Z*high*t
        radius = width * (max(0.,1-t)**1.1 * (1.-crown)+crown) * (1+.09*sin(t*9+angle))
        if j == len(beds)-1:
            radius *= .76
        row = []
        for k, a in enumerate(marks):
            f = (flute[k] + .092*sin(3*a+6*t+angle) + .067*cos(7*a-7*t)
                 + rng.uniform(-.046,.046))
            theta = a+.087*sin(4*t+angle) + rng.uniform(-.012,.012)
            cut = sin(a*2+angle)*.052 + cos(3*a+4*t)*.048 + .114*cos(a+angle)
            dz = 0. if not j else r*min(t*6.,1.)*(cut+rng.uniform(-.033,.033))
            if j == len(beds)-1:
                dz += r*.21*sin(a+angle)
            p = center + V((cos(theta)*r*radius*f, sin(theta)*depth*radius*f, dz))
            c = volcanic_color(rng,t,theta,edge,wet,ash)
            row.append(m.vert(p,c))
        if last is None:
            m.face(row[::-1], "stone")
        else:
            m.stitch(last, row, "stone")
        last = row
    top = m.vert(base+lean+Z*(high+.094*r)+bend*.3, tint(CALCITE,.62))
    for k, i in enumerate(last):
        m.face((i, last[(k+1)%n], top), "stone")


def basalt_block(m, rng, center, radii, n=7, mat="stone", color=BASALT, flat=False):
    """Spalled polygonal rock, with two skew cleavage planes and a split crown."""
    c, (rx, ry, rz) = V(center), radii
    rnd = rng.uniform
    a0 = rnd(0,tau)
    marks = [(tau*(k+rnd(-.18,.18))/n, rnd(.75,1.24)) for k in range(n)]
    angle = Matrix.Rotation(a0, 3, 'Z')
    rings = []
    for j, (z, radius) in enumerate(((-.65,.83), (.22,1.04), (.81,.57))):
        row = []
        for a, f in marks:
            r = f * radius * rnd(.83,1.19)
            dz = z+.22*cos(a+.36)+rnd(-.13,.13)
            p = c + angle @ V((rx*(cos(a)*r+.18*z), ry*(sin(a)*r+.08*z), rz*dz))
            if flat:
                p.z = max(0.,p.z)
            row.append(m.vert(p, tint(color,rnd(.74,1.21)*(.48+.34*j))))
        if rings:
            m.stitch(rings[-1],row,mat)
        rings.append(row)
    m.face(rings[0][::-1],mat)
    m.face(rings[-1],mat)


def spire():
    rng, m = Random(291), Mesh()
    pillar(m,rng,(0,0,0),17.7,3.8,3.3,(1.52,.05),17,8,crown=.37)
    pillar(m,rng,(-1.85,-.45,0),13.42,2.14,2.45,(-.32,.27),13,5,crown=.45)
    pillar(m,rng,(2.13,.61,0),11.8,2.47,2.24,(1.68,.76),12,5,crown=.29)
    pillar(m,rng,(.26,-2.36,0),9.17,1.94,1.58,(-.19,-.12),10,4,crown=.51)
    pillar(m,rng,(1.7,2.01,0),14.5,1.92,1.76,(1.,-.18),9,4,crown=.32)
    pillar(m,rng,(-3.06,1.26,0),6.1,1.48,1.89,(-.35,.31),9,3,crown=.56)
    for k in range(12):
        a = k/12*tau
        size = rng.uniform(.68,1.7)
        basalt_block(m,rng,phase(a)*rng.uniform(3.1,4.4)+Z*size*.32,
                      (size, size*rng.uniform(.69,1.23), size*rng.uniform(.8,1.75)),
                      6, flat=True, color=fade(BASALT, PORPHYRY, rng.uniform(0,.34)))
    return m.finish(CONFIG["spire"][1], height=18.)


def arch():
    rng, m = Random(9081), Mesh()
    # Independent silhouettes for the jointed roof and the water-eroded intrados.
    # Entries are the exterior XZ, interior XZ, centre Y and longitudinal half-depth.
    curve = [
        (-14.8,0,-6.2,0,.48,4.83), (-14.3,3,-7.3,2.2,.23,4.48),
        (-13.95,5,-8.44,5.1,.19,3.93), (-14.3,7.9,-7.85,7,.57,3.83),
        (-13.3,10.3,-7.7,8.67,.96,4.22), (-12.1,13.8,-6.26,9.7,1.25,4.4),
        (-10.55,15.95,-5.24,10.79,1.27,3.73), (-8.47,16.25,-3.69,11.06,1.38,3.25),
        (-6.14,16.4,-2.41,11.78,1.56,3.44), (-4.06,15.45,-1.62,11.13,1.88,3.17),
        (-1.7,16.07,-.09,11.8,1.89,2.87), (.35,15.54,1.06,11.67,1.67,2.96),
        (2.36,15.77,2.93,11.55,1.65,3.37), (4.68,16.46,3.98,10.4,1.5,3.47),
        (7.2,16.65,5.23,10.02,1.27,3.95), (9.13,16.32,5.98,8.36,1.08,4.02),
        (11.77,14.94,6.89,7.64,.94,3.68), (13.4,12.07,7.6,5.78,.55,3.9),
        (13.8,9.36,7.27,4.38,.24,4.11), (13.84,6.06,7.48,2.81,.2,4.37),
        (14.94,3.19,6.49,1.44,.14,4.95), (15.37,0,5.81,0,.07,5.14)]
    samples = []
    for a,b in zip(curve,curve[1:]):
        samples.extend([a,fade(a,b,.5)])
    samples.append(curve[-1])
    n = 14
    rings = []
    for j, (ox,oz,ix,iz,y,depth) in enumerate(samples):
        ctr = V(((ox+ix)*.5, y, (oz+iz)*.5))
        radial = V(((ox-ix)*.5, 0, (oz-iz)*.5))
        layer = (.024 if j % 2 else -.034)+rng.uniform(-.046,.053)
        row = []
        for i in range(n):
            a = tau*i/n + .04*sin(j*1.37+i*.55)
            u, v = cos(a), sin(a)
            uv = u*abs(u)**(-.29) if abs(u)>.001 else 0.
            vv = v*abs(v)**(-.31) if abs(v)>.001 else 0.
            r = 1+layer+.064*sin(j*.79+i*3.71)+rng.uniform(-.084,.084)
            p = ctr + (radial*uv - Y*depth*vv)*r
            if j and j+1<len(samples):
                p.z += rng.uniform(-.29,.29)+.25*sin(a*3+j*.88)
                p.x += rng.uniform(-.18,.18)
            shade = volcanic_color(rng,limit(p.z/18.),a,u*.6+layer,.35,.49)
            row.append(m.vert(p,tint(shade,.8+.32*u)))
        if rings:
            m.stitch(rings[-1],row,"stone")
        rings.append(row)
    m.face(rings[0][::-1],"stone")
    m.face(rings[-1],"stone")
    # Fracture buttresses are offset in depth so that the silhouette reads from either side.
    for pt,h,w,d,lean,n,beds in (
        ((-10.45,-1.52,0),16.25,3.53,3.21,(.43,.5),12,5),
        ((-13.77,-.38,0),10.86,2.64,2.9,(.7,.41),10,4),
        ((-8.64,3.34,0),17.13,3.05,2.36,(-.14,-.35),11,4),
        ((10.57,-1.74,0),17.89,3.48,3.18,(-1.13,.63),13,5),
        ((13.52,-.26,0),11.81,2.73,3.13,(-.14,.64),9,4),
        ((9.88,3.3,0),14.77,3.44,2.98,(-.86,-.58),10,4),
        ((7.65,-2.45,0),6.85,1.58,1.83,(.85,.6),8,3)):
        pillar(m,rng,pt,h,w,d,lean,n,beds,crown=rng.uniform(.34,.61),ash=.51)
    for i in range(12):
        angle = tau*(i%6)/6
        side = 1 if i>5 else -1
        pt = V((side*(10.59+3.77*cos(angle)),4.15*sin(angle),.56))
        basalt_block(m,rng,pt,(rng.uniform(1.1,2.2),1.76,rng.uniform(1.35,2.9)),6,flat=True)
    for i in range(7):
        x = rng.uniform(-6.15,6.2)
        basalt_block(m,rng,(x, rng.uniform(-1.3,3.82),15.78),
                     (rng.uniform(.8,1.7),1.25,rng.uniform(.61,1.53)),7)
    return m.finish(CONFIG["arch"][1], width=32.)


# --- Export checks. Read counts and bounds from the written binary's JSON, not the source mesh. ---

def export_model(key, obj):
    name, _, min_tris, max_tris, budget = CONFIG[key]
    path = MODELS / (name+".glb")
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format='GLB', use_selection=True,
        export_yup=True, export_animations=False, export_extras=False,
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6,
        export_draco_position_quantization=16, export_draco_normal_quantization=12,
        export_draco_texcoord_quantization=14, export_draco_color_quantization=10,
        export_vertex_color='NAME', export_vertex_color_name='Pigment', export_all_vertex_colors=False,
        export_texcoords=True, export_normals=True, export_materials='EXPORT')
    data = path.read_bytes()
    assert data[:4] == b'glTF' and struct.unpack_from("<I",data,8)[0] == len(data)
    doc = json.loads(data[20:20+struct.unpack_from("<I",data,12)[0]])
    assert len(doc['nodes']) == len(doc['meshes']) == 1
    assert not {"scale", "translation", "rotation", "matrix"}.intersection(doc["nodes"][0])
    primitives = doc['meshes'][0]['primitives']
    acc = doc['accessors']
    count = sum(acc[p['indices']]['count']//3 for p in primitives)
    attrs = [p["attributes"] for p in primitives]
    lo, hi = [[round(fn(acc[a["POSITION"]][k][j] for a in attrs),5) for j in range(3)]
              for k, fn in (("min",min), ("max",max))]
    print(f"GLB {name} / {count} tris / {len(data)} B / XYZ bounds {lo} to {hi}", flush=True)
    assert all('KHR_draco_mesh_compression' in p.get('extensions',{}) for p in primitives)
    assert all({"COLOR_0", "NORMAL", "TEXCOORD_0"}.issubset(a) for a in attrs)
    assert abs(lo[1]) < .0001
    assert min_tris <= count <= max_tris, (key, count)
    assert budget is None or len(data)<budget
    expected = {"vent":"Mat_VentGlow", "beacon":"Mat_BeaconGlow", "wreck":"Mat_WreckEmergency"}.get(key)
    if expected:
        assert any(a["name"] == expected and max(a["emissiveFactor"])>0 for a in doc["materials"])
    else:
        assert len(primitives)==1
    assert any('normalTexture' in mat and 'baseColorTexture' in mat['pbrMetallicRoughness']
               for mat in doc["materials"])


# --- Cycles inspection stills. Cameras, the topographic seabed and water are never exported. ---

def shot_instance(obj, position, scale=1., yaw=0.):
    it = bpy.data.objects.new("Plate_"+obj.name, obj.data)
    bpy.context.collection.objects.link(it)
    it.location, it.scale, it.rotation_euler.z = position, (scale,)*3, radians(yaw)
    return it


def light(at, target, rgb, power, size, kind='AREA'):
    data = bpy.data.lights.new("Rig_"+kind, kind)
    data.energy, data.color = power, rgb
    if kind == 'AREA':
        data.shape = 'DISK'
        data.size = size
    else:
        data.shadow_soft_size = size
        if kind == 'SPOT':
            data.spot_size, data.spot_blend = .88, .85
    obj = bpy.data.objects.new(data.name,data)
    obj.location = at
    if target is not None:
        obj.rotation_euler = (V(target)-V(at)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def sea_haze(w, h, seed, focus, strength):
    """Spectral in-scattering plate mixed using the Cycles mist pass, in scene-linear space."""
    rng = np.random.default_rng(seed)
    v,u = np.indices((h,w), dtype=np.float32)
    u, v = u/w, v/h
    ray = (u - focus + .12)/(1.91-v)
    beam = np.zeros_like(u)
    for f, weight in ((8, .7), (19,.47), (42,.27), (72,.16), (180,.07)):
        wave = np.sin(f*ray*tau+rng.uniform(0,6.28))
        beam += np.exp(3.5*(wave-1))*weight
    drift = .019*np.cos(u*21+v*11)+.024*np.sin(v*14-u*9)
    caustic = np.exp(-((ray-.061)*4.)**2)
    halo = np.exp(-(((u-focus)*2.4)**2 + ((v-.8)*1.18)**2))
    halo2 = np.exp(-(((u-.2)*2.9)**2 + ((v-.72)*1.4)**2))
    lum = (.034+.40*halo+.14*halo2+.28*caustic*beam*(.05+v**1.65)+drift)*strength
    lum *= (.21+.85*v**.92)*np.clip(1.-.88*(u-.48)**2, .2, 1.)
    px = np.ones((h,w,4), dtype=np.float32)
    px[:,:,0] = .0018+.07*lum
    px[:,:,1] = .008+.79*lum
    px[:,:,2] = .019+1.26*lum
    img = bpy.data.images.new("Scattering",width=w,height=h,float_buffer=True)
    img.pixels.foreach_set(px.ravel())
    img.update()
    return img


def setup_camera(name, at, aim, width, *, blue=.76, focus=.6, mist=.8):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 40
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = 'OPENIMAGEDENOISE'
    scene.cycles.max_bounces = 5
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 3
    scene.cycles.volume_bounces = 1
    scene.cycles.sample_clamp_indirect = 4.
    scene.render.resolution_x, scene.render.resolution_y = 1280,720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = '8'
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = .35
    world = bpy.data.worlds.new("Hadal water")
    world.use_nodes = True
    world.node_tree.nodes.get("Background").inputs["Color"].default_value = (.025,.069,.116,1.)
    scene.world = world
    camera = bpy.data.cameras.new("InspectionCamera")
    obj = bpy.data.objects.new("InspectionCamera",camera)
    bpy.context.collection.objects.link(obj)
    obj.location = at
    forward = V(aim)-V(at)
    obj.rotation_euler = forward.to_track_quat('-Z','Y').to_euler()
    dist = forward.length
    camera.lens = 36.*dist/width
    camera.clip_start, camera.clip_end = .015, 500.
    scene.camera = obj
    scene.render.filepath = str(RENDERS / (RENDER_NAMES[name]+".png"))
    scene.view_layers[0].use_pass_mist = True
    world.mist_settings.start = max(.1, dist-width*.18)
    world.mist_settings.depth = width*mist
    world.mist_settings.falloff = 'QUADRATIC'
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    new, link = tree.nodes.new, tree.links.new
    rgb = new("CompositorNodeRLayers")
    water = new("CompositorNodeImage")
    water.image = sea_haze(1280,720,578,focus,blue)
    mix = new("CompositorNodeMixRGB")
    if name == "vent":
        # Preserve the absorption of the foreground volume on pixels with no nearby surface.
        attenuation = new("CompositorNodeMath")
        attenuation.operation = 'MULTIPLY'
        attenuation.inputs[1].default_value = .35
        link(rgb.outputs["Mist"],attenuation.inputs[0])
        link(attenuation.outputs[0],mix.inputs[0])
    else:
        link(rgb.outputs["Mist"],mix.inputs[0])
    link(rgb.outputs["Image"], mix.inputs[1])
    link(water.outputs[0], mix.inputs[2])
    glow = new("CompositorNodeGlare")
    glow.glare_type = 'FOG_GLOW'
    glow.quality = 'HIGH'
    glow.inputs["Threshold"].default_value = .94
    glow.inputs["Strength"].default_value = .31
    glow.inputs["Size"].default_value = .51
    link(mix.outputs[0],glow.inputs[0])
    link(glow.outputs[0],new("CompositorNodeComposite").inputs[0])
    return scene


def seabed(at, aim, width, seed):
    """Buried plinth, ripples, talus aprons and backscatter at multiple depths."""
    rng, m = Random(seed), Mesh()
    f = unit(V(aim)-V(at))
    e = unit(f.cross(Z))
    north = Z.cross(e)
    origin = V((aim[0],aim[1],0.))
    w = width
    floor_rock = lin("53626a")
    def elevation(x,y):
        r = sin(13*x+4*y)+.28*sin(63*y+25*x)+.13*sin(113*x-132*y+.6*sin(37*x))
        return w*(.003 + r*(.0028 + .024*min(1.,x*x+y*y)) + .03*max(0.,y-.24))
    grid = []
    n = 106
    for j in range(n):
        row = []
        for i in range(n):
            x = (i+rng.uniform(-.29,.29))/(n-1)*2-1
            y = (j+rng.uniform(-.28,.28))/(n-1)*1.92-.72
            p = origin+w*(e*x+north*y)+Z*(elevation(x,y)+rng.uniform(-.00046,.00046)*w)
            color = tint(floor_rock,rng.uniform(.73,1.15)*(.72+.18*cos(42*x+17*y)))
            row.append(m.vert(p,color))
        if grid:
            m.stitch(grid[-1],row,"stone",smooth=True,closed=False)
        grid.append(row)
    for _ in range(605):
        x, y = rng.uniform(-.71,.71), rng.uniform(-.56,.8)
        big = (abs(x)>.41 or y>.3 or y<-.3) and rng.random()<.32
        r = w*(.0012+rng.random()**4*(.069 if big else .015))
        center = origin+w*(x*e+y*north)+Z*elevation(x,y)
        basalt_block(m,rng,center,(r,r*rng.uniform(.63,1.45),r*rng.uniform(.32,1.09)),5,
                      color=fade(SHALE,PORPHYRY,rng.random()*.38))
    m.finish("Benthic apron",grounded=False)
    # Distant snow is smaller than a pixel. Nearby particles get a faint icy glint.
    coords, faces, cols = [], [], []
    dist = (V(at)-V(aim)).length
    up = unit(e.cross(f))
    for i in range(1350):
        depth = rng.uniform(.39,1.52)
        pos = V(at)+depth*(dist*f+w*(rng.uniform(-.52,.52)*e+rng.uniform(-.29,.29)*up))
        if pos.z < 0.:
            continue
        r = w*depth*(.00018+.00069*rng.random()**3)
        k = len(coords)
        coords.extend((pos-r*e, pos+r*.72*e-r*.4*up, pos+r*up))
        faces.append((k,k+1,k+2))
        cols.extend([(rng.uniform(.18,.44),rng.uniform(.51,.82),.88,1.)]*3)
    mesh = bpy.data.meshes.new("Particulate")
    mesh.from_pydata(coords,[],faces)
    attr = mesh.color_attributes.new(name="Ice",type='BYTE_COLOR',domain="POINT")
    attr.data.foreach_set('color',np.asarray(cols,dtype=np.float32).ravel())
    ice = bpy.data.materials.new("Water ice")
    ice.use_nodes = True
    tree = ice.node_tree
    vc = tree.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = 'Ice'
    bs = tree.nodes.get("Principled BSDF")
    tree.links.new(vc.outputs[0],bs.inputs["Base Color"])
    tree.links.new(vc.outputs[0],bs.inputs["Emission Color"])
    bs.inputs["Emission Strength"].default_value = .29
    mesh.materials.append(ice)
    particles = bpy.data.objects.new("Marine snow",mesh)
    bpy.context.collection.objects.link(particles)
    particles.visible_shadow = False


def geology_set(models):
    at, aim, w = (5.6,-60.2,14.7), (-.28,0,8.25), 53.
    s = setup_camera("geology",at,aim,w,blue=.59,focus=.63,mist=1.08)
    shot_instance(models["spire"],(-18.6,.23,0),1.,-13)
    shot_instance(models["arch"],(7.48,0,0),1.,-7)
    seabed(at,aim,w,617)
    for pos, scale, rot in [((-37,33,-2),1.66,60),((-15,41,-1),1.23,47),
                            ((33,36,-1),1.72,219),((24,24,-1),.69,-60)]:
        shot_instance(models["spire"],pos,scale,rot)
    light((-12,-11,27),(-2,-1,7),(.77,.935,1.),11100,11)
    light((16,7,24),(7,0,6),(.19,.72,1.),24400,9)
    light((-25,7,15),(-16,1,9),(.13,.71,1.),9600,7)
    light((25,-9,12),(11,0,8),(.44,.66,1.),4610,9)
    light((8,9,9),(6,-1,2),(.09,.63,1.),4200,6)
    return s


def render_locked(scene):
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 6
    with (ROOT / "blender" / ".render.lock").open("a+") as lock:
        print("Waiting for shared Cycles lock:",scene.render.filepath,flush=True)
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        try:
            bpy.ops.render.render(write_still=True)
        finally:
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
    png = Path(scene.render.filepath).read_bytes()
    assert png[:8] == b'\x89PNG\r\n\x1a\n' and struct.unpack(">II",png[16:24])==(1280,720)
    print("INSPECTION",scene.render.filepath,len(png),"bytes",flush=True)


# --- Black Smoker: concentric chimney accretion and branching vents in a broken lava bed. ---

COAL, OXIDE, SULFUR = lin("25292d"), lin("ab6233"), lin("d8be87")
ANHYDRITE, MANGANESE = lin("afb3a3"), lin("4c4843")
# Foot XY, lip height, stack radius, lateral growth, radial resolution, mineral courses
STACKS = [
    ((-.42,.47),14.,1.58,(.07,.13),23,12), ((1.65,.29),10.82,1.15,(.67,.12),19,10),
    ((-2.15,.0),8.69,1.11,(-.81,-.08),17,9), ((.53,-1.73),6.93,.97,(.52,-.55),16,8),
    ((-1.01,-1.92),4.85,.74,(-.29,-.58),14,6)]
MOUTHS = []


def cooling_plates(m, rng):
    # Separate lips top & bottom along every crack make it read even under oblique light.
    n, count = 13, 11
    slots = []
    for k in range(n):
        a = tau*(k+rng.uniform(-.18,.18))/n
        reach = rng.uniform(4.93,5.86)
        row = []
        for j in range(count):
            t = j/(count-1)
            theta = a + sin(6.*t+k)*.117 + rng.uniform(-.084,.084)
            r = .31+(reach-.31)*t
            dz = 2.62*(1-t**1.43)+rng.uniform(-.145,.148)+.18*cos(theta*3.4+t*5.7)
            z = max(.125,dz) if j<count-1 else .01
            w = rng.uniform(.025,.109)*max(.18, sin(t*pi)**.68)
            v, tangent = phase(theta), phase(theta+pi/2)
            p = v*r + Z*z
            d = .16*rng.uniform(.62,1.33)
            pts = (p-tangent*(w+.106)+Z*d, p-tangent*w, p+tangent*w, p+tangent*(w+.096)+Z*d)
            row.append(pts)
        slots.append(row)
    for k, groove in enumerate(slots):
        neighbor = slots[(k+1)%n]
        last = last_stripe = None
        crust = []
        for j, (q, o) in enumerate(zip(groove,neighbor)):
            mid = q[3].lerp(o[0],rng.uniform(.4,.61))+Z*rng.uniform(.07,.34)
            if j==count-1:
                mid.z = .058
            row = [m.vert(pt, col) for pt,col in zip((q[2],q[3],mid,o[0],o[1]),
                (OXIDE,tint(COAL,1.74),tint(MANGANESE,rng.uniform(.69,1.14)),tint(COAL,1.44),OXIDE))]
            crust.append([m.p[i] for i in row])
            stripe = [m.vert(q[i],OXIDE) for i in (1,2)]
            if last:
                m.stitch(last,row,"sulfide",closed=False,reverse=True)
                m.stitch(last_stripe,stripe,"ventglow",closed=False,reverse=True)
            last, last_stripe = row, stripe
        if k%3 != 1:
            j = 4 + k%4
            a,b,c = crust[j],crust[j+1],crust[j+2]
            vein = [a[0], a[1], a[1].lerp(a[2],.46)+Z*.018, b[2]+Z*.018,
                    b[2].lerp(b[3],.47)+Z*.018, c[3]+Z*.015]
            m.hose(vein,[.035,.048,.033,.041,.023,.005],OXIDE,"ventglow",5)
        floor_ring = [m.vert((m.p[i].x,m.p[i].y,0.),COAL) for i in last]
        m.stitch(last,floor_ring,"soot",closed=False,reverse=True)
    # A dark core closes the underside and the gaps at the origin.
    m.profile((0.,0.,0.),Z,[(0,4.72),(.43,3.58),(2.24,1.4)],23,COAL,"soot",smooth=False)


def chimney(m,rng,definition):
    (x,y), top, radius, lean, n, layers = definition
    start, trend = V((x,y,.44)), V((*lean,0.))
    drift = phase(rng.uniform(0,tau))*radius*.16
    def center(t):
        return start + trend*t + Z*t*(top-start.z) + drift*(sin(t*5.35)+.34*sin(t*13.1))
    phase0 = rng.uniform(0,tau)
    marks = [tau*(i+rng.uniform(-.19,.19))/n+phase0 for i in range(n)]
    groove = [rng.uniform(.76,1.24) for _ in marks]
    rim_c = [rng.uniform(-.142,.091) for _ in marks]
    bands = [rng.uniform(.42,1.43) for _ in range(layers)]
    sec, t = [(0.,1.39,0.)], 0.
    for k, height in enumerate(bands):
        a = .97*height/sum(bands)
        w = rng.uniform(.91,1.13)
        sec.extend(((t+a*.46,.91*w,-.32),(t+a*.83,w*rng.uniform(1.03,1.29),.18),
                    (t+a,w*.91,.78)))
        t += a
    sec.extend(((.99, .98, .44), (1.,.95,.1), (1.,.64,-.1),
                (.978,.56,-.85), (.92,.48,-1.), (.76,.34,-1.)))
    edge_idx = len(sec)-5
    tip = center(1.)
    lip = radius*.535
    MOUTHS.append((tip,lip))
    rings = []
    for j,(t,w,patina) in enumerate(sec):
        c = center(t) if j<=edge_idx else tip-Z*(1-t)*(top-start.z)
        row = []
        for i, a in enumerate(marks):
            u = a+.073*sin(t*4.3+phase0)+.021*sin(9*t+2*a)
            lip_cut = radius*(rim_c[i]+.046*cos(a*3)+.087*sin(a))
            dz = .084*radius*(sin(a*3+6*t)+.44*sin(7*a-12*t)+rng.uniform(-.33,.33))
            if j>=edge_idx-1:
                dz = lip_cut
            trend_r = (.533 + .74*(1.-t)**1.92 + .081*sin(t*8+phase0)*sin(pi*t))
            r = radius*w*trend_r*(groove[i]+.061*sin(3*a+t*12)+rng.uniform(-.064,.064))
            if j>=edge_idx:
                r = w*lip*(groove[i]*.7+.27+rng.uniform(-.055,.055))
            pos = c + phase(u)*r + Z*dz
            k = limit(.34+.43*sin(4*a+4*t)+.18*cos(t*26)+patina*.38)
            color = fade(COAL, MANGANESE, k)
            color = fade(color,OXIDE,limit(.39+.51*cos(3*a+6*t+phase0))*limit(1.-1.13*t))
            color = fade(color, ANHYDRITE if t>.36 else SULFUR,
                         limit((.23+.23*sin(t*39+phase0)+patina*.54)*(.43+.54*k)))
            if j>edge_idx-2:
                color = fade(COAL,lin("090b0d"),limit((j-edge_idx+1)/3))
            row.append(m.vert(pos,tint(color,rng.uniform(.72,1.27))))
        if rings:
            m.stitch(rings[-1],row,"sulfide" if j<edge_idx else "soot",smooth=j<edge_idx-1)
        else:
            m.face(row[::-1],"sulfide")
        rings.append(row)
    m.face(rings[-1],"soot")
    # Accretion fans, small lateral buds and friable deposits grow out of the main flute.
    for k in range(layers+3):
        j = rng.randint(2,3*layers-1)
        i = rng.randrange(n)
        t = sec[j][0]
        a = marks[i]
        p = m.p[rings[j][i]].copy()
        size = rng.uniform(.135,.34)*radius
        height = size*rng.uniform(.5,2.3)
        col = fade(OXIDE if t<.54 else COAL,ANHYDRITE,rng.uniform(.04,.55))
        basalt_block(m,rng,p-phase(a)*size*.21,(size*.83,size*.93,height),5,"sulfide",col)
    for k in range(3):
        z = rng.uniform(.29,.77)
        side = phase(phase0+k*2.13)
        base = center(z)+side*radius*(.51+.24*(1-z))
        h = radius*rng.uniform(.54,1.63)
        r = radius*rng.uniform(.15,.29)
        d = unit(Z+side*rng.uniform(.21,.47))
        m.profile(base,d,[(0.,r*1.33),(.37*h,r),(.68*h,r*1.13),
                  (.88*h,r*.82,ANHYDRITE),(h,r*.61,COAL),(h,r*.31,COAL),
                  (.87*h,r*.23,lin("0c1113"))],7,MANGANESE,"sulfide",smooth=False)


def vent():
    rng, m = Random(2785), Mesh()
    MOUTHS.clear()
    cooling_plates(m,rng)
    for spec in STACKS:
        chimney(m,rng,spec)
    for i in range(48):
        a = tau*(i+rng.uniform(-.32,.32))/48
        r = rng.uniform(2.37,5.12)
        size = rng.uniform(.24,.74)
        base = phase(a)*r+Z*max(.12,2.58-.449*r)
        basalt_block(m,rng,base,(size,size*.94,size*rng.uniform(.75,1.78)),6,
                     "sulfide",fade(COAL,OXIDE,rng.uniform(.08,.46)),flat=True)
    height = max(p.z for p in m.p)
    for tip,_ in MOUTHS:
        tip.z *= 14./height
    return m.finish(CONFIG["vent"][1],height=14.)


# --- Physical stencil decals. The same stroked lettering survives close inspection in WebGL. ---

GLYPHS = {
    "0":("b0 f0 h2 h8 fa ba 98 92 b0",),
    "1":("92 c0 ca","99 f9"), "2":("90 e0 h2 h4 97 9a ha",),
    "4":("f0 96 97 h7","f0 fa"), "9":("aa fa h8 h2 f0 b0 92 94 b6 h6",),
    "A":("9a c0 e0 ha","a6 g6"), "C":("h2 f0 b0 92 98 ba fa h8",),
    "D":("9a 90 e0 h3 h7 ea 9a",), "E":("h0 90 9a ha","95 f5"),
    "H":("90 9a","h0 ha","95 h5"), "I":("94 94","d0 da","a0 g0","aa ga"),
    "K":("90 9a","h0 96","d4 ha"), "N":("9a 90 ha h0",),
    "O":("b0 f0 h2 h8 fa ba 98 92 b0",), "R":("9a 90 f0 h2 h4 f6 96","d6 ha"),
    "S":("h1 f0 b0 92 94 b5 f5 h6 h8 fa ba 99",),
    "T":("90 h0","d0 da"), "U":("90 98 ba fa h8 h0",),
    "-":("a5 g5",), " ":(),
}


def stencil(m, text, surface, height, pigment, mat, aspect=.67, thickness=.155, tracking=.23):
    # Digits 9..h represent the nine equal horizontal units. 0..a from cap to baseline.
    width = height*aspect
    advance = width+height*tracking
    def xy(token):
        return V((((int(token[0],18)-9)/8-.5)*width,(.5-int(token[1],11)/10)*height))
    for i,char in enumerate(text):
        x = (i-.5*(len(text)-1))*advance
        for line in GLYPHS[char]:
            points = [xy(s) for s in line.split()]
            for a,b in zip(points,points[1:]):
                d = b-a
                if d.length<1e-7:
                    continue
                d.normalize()
                n = V((-d.y,d.x))*thickness*.5*height
                a,b = a-d*height*thickness*.37,b+d*height*thickness*.37
                m.poly([surface(x+p.x,p.y) for p in (a-n,b-n,b+n,a+n)],pigment,mat)


# --- Recorder. Axial pressure vessel isolated from a sacrificial hexagonal crash frame. ---

TANGERINE = lin("fb6814")
YELLOW = lin("ffb51e")
TITAN = lin("9aaeb5")
PALE = lin("e2e4d5")
GRAPHITE = lin("2a3743")
GASKET = lin("101923")
INK = lin("151b21")


def curved_patch(m,theta,r,z,w,h,col,mat,steps=8):
    lo, hi = [], []
    for i in range(steps+1):
        d = phase(theta+(i/steps-.5)*w/r)
        lo.append(m.vert(d*r+Z*(z-h*.5),col))
        hi.append(m.vert(d*r+Z*(z+h*.5),col))
    m.stitch(lo,hi,mat,closed=False)


def recorder_cell(m):
    # Torispherical end caps, retaining glands and two safety-yellow isolation bands.
    m.profile((0,0,0),Z,[(.138,.184),(.165,.24),(.21,.287),(.286,.322),
              (.327,.336),(.897,.336),(.962,.322),(1.02,.27),(1.051,.197)],32,
              TANGERINE,"core")
    for z in (.315,.916):
        m.profile((0,0,z),Z,[(-.066,.324),(-.054,.342),(-.043,.349),(.043,.349),
                  (.054,.342),(.066,.324)],28,YELLOW,"core",caps=False)
        for t in (-.051,.051):
            m.profile((0,0,z+t),Z,[(-.007,.345),(.007,.345)],28,GRAPHITE,"seal",caps=False)
        m.profile((0,0,z),Z,[(-.012,.35),(.012,.35)],28,PALE,"ink",caps=False)
    m.profile((0,0,0),Z,[(.998,.282),(1.02,.292),(1.064,.288),(1.079,.257),
              (1.08,.177),(1.111,.161)],30,TITAN,"titanium")
    for i in range(12):
        d = phase(i*tau/12)
        m.rod(.234*d+1.074*Z,.234*d+1.096*Z,.019,GRAPHITE,"titanium",6,smooth=False)
        if i%2:
            m.rod(.234*d+1.096*Z,.234*d+1.099*Z,.009,INK,"seal",6,smooth=False)
    # Striped shoulder registration and curved, painted identifier plates front and rear.
    for a in (-pi/2,pi/2):
        curved_patch(m,a,.339,.604,.307,.323,YELLOW,"core")
        curved_patch(m,a,.342,.709,.293,.076,INK,"ink")
        stencil(m,"REC",lambda u,v: .344*phase(a+u/.344)+Z*(.709+v),.039,PALE,"ink",.69,.155,.28)
        stencil(m,"09",lambda u,v: .345*phase(a+u/.345)+Z*(.574+v),.115,INK,"ink",.645,.165)
        for k in range(17):
            h = .026 if k%4 else .036
            curved_patch(m,a+(.0123/.343)*(k-8),.343,.476,.0041*(1+k%3),h,INK,"ink",1)
        for z in (.423,.785):
            for j in range(6):
                u = (j-2.5)*.048
                m.poly([.338*phase(a+(u+du)/.338)+(z+dz)*Z
                        for du,dz in ((-.021,-.018),(.003,-.018),(.023,.018),(-.001,.018))],
                       GRAPHITE,"ink")
    for i in (0,3):
        a = -pi/2+tau*(i+1)/6
        d,u = phase(a),phase(a+pi/2)
        for z,r in ((.589,.088),(.735,.039)):
            at = d*.316+Z*z
            m.profile(at,d,[(0,r),(.029,r*1.1),(.054,r),(.058,r*.76),(.038,r*.71)],
                      12,TITAN,"titanium",smooth=False)
            m.rod(at+d*.039,at+d*.051,r*.68,INK,"seal",12)
            m.rod(at+d*.051,at+d*.067,r*.39,YELLOW if z>.7 else GRAPHITE,"core",6,smooth=False)
        for sign in (-1,1):
            m.hose([.335*d+u*.083*sign+Z*.424,.351*d+u*.113*sign+Z*.476,
                    .352*d+u*.112*sign+Z*.746,.332*d+u*.086*sign+Z*.818],
                   .011,TITAN,"titanium",6)
    # Redundant locator LEDs under a protective status brow.
    for a in (-pi/2,pi/2):
        d = phase(a)
        curved_patch(m,a,.353,.916,.251,.087,GRAPHITE,"seal",7)
        for k in range(-2,3):
            e = phase(a+k*.131)
            m.rod(e*.35+Z*.916,e*.361+Z*.916,.016,TITAN,"titanium",6)
            m.rod(e*.361+Z*.916,e*.369+Z*.916,.0115,lin("ff771b" if k>0 else "36dbea"),"amber" if k>0 else "locator",6)
        m.hose([.36*d+sign*X*.118+Z*.97 for sign in (-1,1)],.009,TITAN,"titanium",6,True)


def crash_cage(m):
    # Hexagonal toroidal frame and its replaceable ballistic shoes.
    for z in (.219,1.025):
        ring(m,Z*z,Z,.505,.399,.088,YELLOW,"core",6,.014,False)
        ring(m,Z*z,Z,.409,.325,.038,GRAPHITE,"seal",6,0.,False)
        for k in range(6):
            d = phase((k+.5)*pi/3)
            tangent = Z.cross(d)
            loc = d*.438+Z*z
            # Black enamel wear plates set into each face, machined captive screws.
            m.rail(loc-tangent*.117,loc+tangent*.117,.009,.052,GRAPHITE,"seal")
            for s in (-1,1):
                ctr = loc+tangent*.094*s
                m.rod(ctr,ctr+d*.013,.015,TITAN,"titanium",6,smooth=False)
            if k in (1,4):
                for q in range(-1,2):
                    ctr = loc+tangent*q*.042+d*.005
                    m.poly([ctr+tangent*x+Z*y for x,y in
                            ((-.020,-.018),(.002,-.018),(.022,.018),(0,.018))],YELLOW,"ink")
    for k in range(6):
        d = phase(k*tau/6)
        side = Z.cross(d)
        base = d*.508
        m.profile(base,Z,[(0,.079),(.018,.088),(.046,.084),(.065,.066)],
                  8,GASKET,"seal",smooth=False)
        m.profile(base,Z,[(.058,.068),(.075,.072),(.089,.057),(.09,.032)],
                  8,TITAN,"titanium",smooth=False)
        m.rod(base+Z*.076,d*.47+Z*.195,.028,TITAN,"titanium",6,caps=False)
        m.rod(d*.49+Z*.141,d*.467+Z*.205,.049,TANGERINE,"core",6,caps=False)
        axis = d*.469
        m.profile(axis,Z,[(.181,.062),(.211,.072),(.25,.059),(.274,.04),
                  (.96,.04),(.994,.067),(1.052,.07),(1.083,.041)],8,GRAPHITE,
                  "titanium",smooth=False,offset=pi/8)
        for z in (.307,.928):
            m.profile(axis+Z*z,Z,[(-.043,.042),(-.036,.049),(.036,.049),(.043,.042)],
                      8,TITAN,"titanium",smooth=False,caps=False)
            m.rod(axis+Z*(z-.011),axis+Z*(z+.011),.05,INK,"seal",6,caps=False)
        for z in (.219,1.025):
            p = d*.518+Z*z
            m.rod(p,p+d*.036,.035,TITAN,"titanium",6,smooth=False)
            m.rod(p+d*.036,p+d*.038,.014,GASKET,"seal",6,smooth=False)
        # Perimeter guard rails, distinct from the telescoping metal suspension.
        m.hose([d*.473+Z*.255,d*.506+Z*.334,d*.516+Z*.428,
                d*.516+Z*.791,d*.501+Z*.902,d*.47+Z*.989],
               .023,TANGERINE,"core",6)
        for z in (.405,.804):
            m.rod(d*.492+Z*z,d*.514+Z*z,.036,GRAPHITE,"seal",6)
        m.rod(d*.39+Z*.204,d*.267+Z*.275,.033,TITAN,"titanium",6,caps=False)
        m.rod(d*.39+Z*1.047,d*.267+Z*.99,.031,TITAN,"titanium",6,caps=False)


def beacon_cap(m):
    # A Fresnel dome and an independently coloured all-round amber collar.
    m.profile(Z*1.066,Z,[(0,.149),(.052,.174),(.077,.168),(.087,.138),(.13,.129)],
              20,GRAPHITE,"titanium")
    m.rod(Z*1.118,Z*1.145,.174,lin("fb7010"),"amber",24,caps=False)
    m.profile(Z*1.147,Z,[(.0,.133),(.035,.136),(.08,.133),(.122,.122),
              (.157,.099),(.18,.068),(.194,.034),(.198,.012)],20,lin("20bfdd"),"locator")
    for z,r in ((1.195,.14),(1.227,.139),(1.267,.127)):
        m.rod(Z*(z-.004),Z*(z+.004),r,GRAPHITE,"titanium",24,caps=False)
    for k in range(4):
        d = phase(pi*.25+k*pi*.5)
        m.hose([d*.154+Z*1.147,d*.151+Z*1.235,d*.133+Z*1.291,d*.089+Z*1.337,
                d*.04+Z*1.356],.0085,TITAN,"titanium",5)
    m.rod(Z*1.344,Z*1.362,.051,TITAN,"titanium",14)
    # Hoist bail with bent shoulders and a fluted grip, locked to the rear of the top ring.
    m.hose([(s*x,.177,z) for s,x,z in [(-1,.298,1.05),(-1,.302,1.221),
            (-1,.26,1.34),(-1,.187,1.401),(-1,.142,1.412),(1,.142,1.412),
            (1,.187,1.401),(1,.26,1.34),(1,.302,1.221),(1,.298,1.05)]],
           .024,YELLOW,"core",8)
    m.rod((-.143,.177,1.412),(.143,.177,1.412),.036,GASKET,"seal",12)
    for k in range(-3,4):
        x = k*.043
        m.rod((x-.004,.177,1.412),(x+.004,.177,1.412),.039,GRAPHITE,"titanium",9,caps=False)
    for s in (-1,1):
        m.rod((.298*s,.178,1.03),(.298*s,.178,1.125),.054,TITAN,"titanium",8,smooth=False)
        m.rod((.299*s,.121,1.091),(.299*s,.135,1.091),.022,INK,"seal",6,smooth=False)


def beacon():
    m = Mesh()
    recorder_cell(m)
    crash_cage(m)
    beacon_cap(m)
    return m.finish(CONFIG["beacon"][1],height=1.4)


def thermal_plume(point, radius, length, seed):
    """Thin, turbulent sulphide plume, volume only. The WebGL renderer supplies its own particles."""
    rng, mesh = Random(seed), Mesh()
    last = []
    for j in range(17):
        t = j/16
        c = Z*(t*length-.16)+V(((.88+.49*sin(seed))*t+.208*sin(t*(10.5+cos(seed))),.19*sin(t*8),0))
        r = (.45+1.32*t+.39*sin(14*t)**2)*radius
        row = [mesh.vert(c+r*phase(i*tau/13)*rng.uniform(.77,1.31),WHITE) for i in range(13)]
        if last:
            mesh.stitch(last,row,"soot")
        else:
            mesh.face(row[::-1],"soot")
        last = row
    mesh.face(last,"soot")
    obj = mesh.finish("Black effluent",grounded=False)
    obj.location = point
    vol = bpy.data.materials.new("Sulphide suspension")
    vol.use_nodes = True
    obj.data.materials[0] = vol
    tree = vol.node_tree
    tree.nodes.clear()
    new, link = tree.nodes.new, tree.links.new
    xyz, noise = new("ShaderNodeTexCoord"),new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 2.86/radius
    noise.inputs["Detail"].default_value = 4.3
    noise.inputs["Roughness"].default_value = .67
    noise.inputs["Distortion"].default_value = .42
    link(xyz.outputs["Object"],noise.inputs["Vector"])
    scale = new("ShaderNodeMapRange")
    scale.inputs["From Min"].default_value = .386
    scale.inputs["From Max"].default_value = .67
    scale.inputs["To Max"].default_value = 4.44/radius
    link(noise.outputs[0],scale.inputs[0])
    sep = new("ShaderNodeSeparateXYZ")
    link(xyz.outputs["Generated"],sep.inputs[0])
    fall = new("ShaderNodeMath")
    fall.operation = "SUBTRACT"
    fall.inputs[0].default_value = 1.
    link(sep.outputs[2],fall.inputs[1])
    mul = new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    link(scale.outputs[0],mul.inputs[0])
    link(fall.outputs[0],mul.inputs[1])
    medium = new("ShaderNodeVolumePrincipled")
    medium.inputs["Color"].default_value = (.018,.022,.029,1.)
    link(mul.outputs[0],medium.inputs["Density"])
    link(medium.outputs["Volume"],new("ShaderNodeOutputMaterial").inputs["Volume"])


def vent_set(models):
    at, aim, w = (0,-39.5,16.8),(0.,0,6.76),33.0
    scene = setup_camera("vent",at,aim,w,blue=.435,focus=.39,mist=1.01)
    # The luminous water must sit behind the volume before compositing. Otherwise
    # sky-depth mist replaces the extinction of the black effluent with clear water.
    f = unit(V(aim)-V(at))
    across = unit(f.cross(Z))
    up = across.cross(f)
    ctr = V(aim)+f*w*1.06
    p = [ctr+w*(x*across+y*up) for x,y in ((-1,-1),(1,-1),(1,1),(-1,1))]
    surface = bpy.data.meshes.new("Deep water")
    surface.from_pydata(p,[],[(0,1,2,3)])
    wall = bpy.data.objects.new("Deep water",surface)
    bpy.context.collection.objects.link(wall)
    wall.visible_diffuse = wall.visible_glossy = wall.visible_shadow = wall.visible_volume_scatter = False
    mat = bpy.data.materials.new("Water backlight")
    surface.materials.append(mat)
    mat.use_nodes = True
    nt = mat.node_tree
    coord, tex, emit = (nt.nodes.new(n) for n in ("ShaderNodeTexCoord","ShaderNodeTexImage","ShaderNodeEmission"))
    tex.image = next(n.image for n in scene.node_tree.nodes if n.type == 'IMAGE')
    nt.links.new(coord.outputs["Window"],tex.inputs["Vector"])
    nt.links.new(tex.outputs[0],emit.inputs["Color"])
    nt.links.new(emit.outputs[0],nt.nodes.get("Material Output").inputs["Surface"])
    site = V((-7.05,.28,0.))
    shot_instance(models["vent"],site)
    shot_instance(models["beacon"],(6.84,-.1,0),9.,-22)
    seabed(at,aim,w,109)
    for i,(p,r) in enumerate(MOUTHS):
        thermal_plume(site+p,r,5.36-i*.45,7853+i)
    light((-10,-9,18),(-7,0,7),(.77,.86,1.),3640,7)
    light((-12,4,13),(-7,0,7),(.16,.66,1.),4940,5.5)
    light((-.5,4,15),(2,0,6),(.32,.79,1.),2650,7)
    light((2,-9,14),(6,0,6),(1.,.81,.69),1780,8)
    light((13,-4,16),(6,0,6),(.55,.82,1.),1760,6)
    light((12,6,13),(6,0,6),(.17,.73,1.),2800,5)
    light((6.7,-.45,11.12),None,(.04,.83,1.),41,.48,'POINT')
    for a in (-.53,-1.77,-2.52):
        light(site+phase(a)*3.75+Z*1.92,None,(1.,.104,.012),104,.39,'POINT')
    return scene


# --- R/V NEREUS-4. The fracture runs through actual plating, stringers, frames and service decks. ---

VERDIGRIS = lin("38616b")
NAVY = lin("213945")
BOOT = lin("262f32")
REDLEAD = lin("87392a")
CORROSION = lin("98502e")
BRIGHT_RUST = lin("c1773d")
MILD_STEEL = lin("727c79")
SALT = lin("c5c2a8")
IVORY = lin("dedcc2")
SLATE = lin("48565a")
PANE = lin("102531")
CABLE = lin("222829")
HOIST = lin("e29530")
LAMP = lin("ffb75e")
HULL_WIDTH = [(-14.35,.074),(-13.74,.69),(-12.9,1.39),(-12.,2.07),(-10.95,2.69),
              (-9.7,3.24),(-8.35,3.62),(-6.85,3.86),(-4.85,3.985),(-2.3,4.03),
              (0.,4.04),(4.,4.045),(6.,4.02),(8.,3.99),(10.,3.94),(11.3,3.88),
              (12.55,3.7),(13.46,3.38),(14.2,2.67)]
SECTIONS = ([-14.35,-13.74,-12.9,-12.,-10.95,-9.7,-8.35,-6.85,-4.85,-3.53,-2.3,-1.12,.18],
            [3.35,4.96,6.06,7.33,8.6,9.94,11.3,12.55,13.46,14.2])
DRAUGHT = [0.,.044,.108,.195,.299,.404,.482,.534,.585,.662,.75,.838,.899,.933,1.]
BILGE = [(0.,.24),(.044,.47),(.108,.652),(.195,.769),(.299,.85),(.404,.907),
         (.482,.937),(.585,.956),(.75,.982),(.899,1.),(1.,1.006)]


def sheer(y):
    return 4.25+1.41*limit((-y-5.6)/8.75)**1.85+.206*limit((y-10.)/4.2)**2


def hull(y,t,sign):
    bow, counter = limit((-y-9.)/5.35), limit((y-10.)/4.2)
    keel = .05+1.03*bow**2 + 1.27*counter**2
    x = sign*lerp(HULL_WIDTH,y)*lerp(BILGE,t)*(1.-.21*bow*(1-t))
    return V((x,y+(2.17*bow**2-1.26*counter**3)*(1-t)**1.39,keel+(sheer(y)-keel)*t))


def normal_at(y,t,side):
    a = hull(y+.015,t,side)-hull(y-.015,t,side)
    b = hull(y,t+.001,side)-hull(y,t-.001,side)
    return unit(a.cross(b))*side


def rivet(m,c,d,r,col=MILD_STEEL,n=5):
    d = unit(d)
    a = unit(d.cross(Z if abs(d.z)<.91 else X))
    b = d.cross(a)
    ring_vertices = [m.vert(c+(a*cos(i*tau/n)+b*sin(i*tau/n))*r,col) for i in range(n)]
    top = m.vert(c+d*r*.52,tint(col,1.34))
    for a,b in zip(ring_vertices,ring_vertices[1:]+ring_vertices[:1]):
        m.face((a,b,top),"iron")


def oxidation(m,rng,y,t,side,w,h):
    # Long, thin triangular oxide runs, always wrapped onto the hull surface.
    path = ((-w,.0),(-.24*w,-.68*h),(-.14*w,-h),(.28*w,-.34*h),(w,.0))
    pts = [hull(y+dy,t+dz,side)+X*side*.014 for dy,dz in path]
    m.poly(pts if side>0 else pts[::-1],fade(REDLEAD,CORROSION,rng.random()),"iron")


def shell_bands(m,rng,aft):
    stations, broken, direction = SECTIONS[aft], (0 if aft else -1), (-1 if aft else 1)
    broken %= len(stations)
    skin = {}
    seam = [0., .24,-.16,.44,.1,-.58,-.36,.17,-.84,-.21,-1.42,-.39,.07,-.35,.23]
    for side in (-1,1):
        skin[side] = []
        ends = []
        for i,y in enumerate(stations):
            line = []
            for j,t in enumerate(DRAUGHT):
                p = hull(y,t,side)
                if i == broken:
                    bend = seam[j] if side==1 else .74*seam[-j-1]
                    p.y += direction*(bend+rng.uniform(-.18,.15))
                    p.x += side*(rng.uniform(-.15,.17)-bend*.19)
                    if j and j+1<len(DRAUGHT):
                        p.z += rng.uniform(-.085,.075)
                line.append(p)
            skin[side].append(line)
        for i,(left,right) in enumerate(zip(skin[side],skin[side][1:])):
            for j,(t,t2) in enumerate(zip(DRAUGHT,DRAUGHT[1:])):
                c = REDLEAD if t<.482 else BOOT if t<.585 else NAVY if t<.899 else SALT if t<.933 else VERDIGRIS
                if t>=.585 and t<.899:
                    c = fade(c,VERDIGRIS,.46 if not aft else .29)
                patina = rng.uniform(.05,.36) if t<.662 else rng.uniform(.015,.15)
                col = tint(fade(c,CORROSION,patina),rng.uniform(.82,1.19))
                pts = (left[j],right[j],right[j+1],left[j+1])
                if side<0:
                    pts = pts[::-1]
                ids = [m.vert(p,tint(col,rng.uniform(.81,1.13))) for p in pts]
                m.face(ids,"shell")
        for i,y in enumerate(stations):
            if i==broken:
                continue
            if y<-13.7 or y>13.8:
                continue
            path = [p+side*X*.013 for p in skin[side][i][2:]]
            m.hose(path,.019,fade(SLATE,CORROSION,rng.random()*.62),n=4,smooth=False)
            for t in (.26,.355,.457,.547,.623,.721,.812,.87,.961):
                if -11.12<y<-5.77 and .655<t<.89:
                    continue
                v = normal_at(y,t,side)
                pt = hull(y,t,side)+v*.023
                rivet(m,pt,v,.041,tint(fade(CORROSION,SALT,rng.uniform(.08,.63)),.94))
                if rng.random()<.54:
                    oxidation(m,rng,y+.042,t,side,rng.uniform(.04,.104),rng.uniform(.035,.19))
        # Weathered rubbing strakes. A split band follows the changing sheer and chine.
        for idx,rad,col in [(5,.042,CORROSION),(8,.065,BOOT),(12,.047,MILD_STEEL),(14,.09,SALT)]:
            pts = [row[idx]+X*side*.028 for row in skin[side]]
            m.hose(pts,rad,col,n=5,caps=True)
        # Knife edge of the torn plate, with an oxidised reverse and individually bent splinters.
        edge = skin[side][broken]
        for j,(a,b) in enumerate(zip(edge,edge[1:])):
            inner = V((-side*.108,-direction*.056,.015))
            m.poly((a,b,b+inner,a+inner),tint(BRIGHT_RUST,rng.uniform(.61,1.21)),"iron")
            if j in (1,3,6,8,9,12):
                d = V((side*rng.uniform(.044,.51),direction*rng.uniform(.32,.96),rng.uniform(-.61,.34)))
                r1,r2 = a.lerp(b,.13),a.lerp(b,.88)
                p = a.lerp(b,.5)+d*.57
                q = a.lerp(b,.33)+d
                m.poly([r1,r2,p+.047*Z,p-.082*Z],fade(VERDIGRIS,CORROSION,rng.random()),"shell")
                m.poly([p-.082*Z,p+.047*Z,q],CORROSION,"iron")
        # An echo of the former name and survey pennant survives on both sides of the bow.
        if not aft:
            def mark(u,v):
                y = -8.49+side*u
                t = .75+v/(sheer(y)-.1)
                return hull(y,t,side) + X*side*.052 - Y*limit((-y-7)/5.)*.023
            stencil(m,"NEREUS-4",mark,.573,IVORY,"shell",.632,.155,.195)
            for k in range(3):
                a = -11.51-k*.249
                m.poly([hull(a+u,t,side)+X*side*.057-Y*.026 for u,t in
                       ((0,.674),(.125,.674),(-.155,.831),(-.283,.831))],HOIST,"iron")
        else:
            def mark(u,v):
                return hull(11.52+side*u,.755+v/4.05,side)+side*X*.052
            stencil(m,"04",mark,.73,SALT,"shell")
    # Welded keel, double deck edge, and the raked stem or broad rounded transom.
    for idx in (0,len(stations)-1):
        if idx==broken:
            continue
        for j,t in enumerate(DRAUGHT[:-1]):
            a,b = skin[1][idx],skin[-1][idx]
            col = REDLEAD if t<.49 else VERDIGRIS
            pts = (b[j],a[j],a[j+1],b[j+1])
            m.poly(pts[::-1] if aft else pts,col,"shell")
        if not aft:
            m.hose([V((0,p.y-.026,p.z)) for p in skin[1][idx]],.099,BRIGHT_RUST,n=7)
    for i in range(len(stations)-1):
        a,b,c,d = skin[-1][i],skin[1][i],skin[1][i+1],skin[-1][i+1]
        m.poly([a[0],d[0],c[0],b[0]],BOOT,"iron")
        left, right = [], []
        for k in range(13):
            l,r = a[-1].lerp(b[-1],k/12),d[-1].lerp(c[-1],k/12)
            if 0<k<12:
                for p,cut in ((l,i==broken),(r,i+1==broken)):
                    if cut:
                        p.y += direction*rng.uniform(-.82,.7)
                        p.z += rng.uniform(-.14,.16)
            left.append(l)
            right.append(r)
        for k in range(12):
            x,y,u,v = left[k],left[k+1],right[k+1],right[k]
            color = tint(SLATE,rng.uniform(.69,1.22))
            m.poly([x,y,u,v],color,"deck")
            m.poly([p-Z*.132 for p in (x,v,u,y)],BOOT,"iron")
            if i==broken or i+1==broken:
                p,q = (x,y) if aft else (u,v)
                m.poly((p,q,q-Z*.132,p-Z*.132),fade(CORROSION,SALT,rng.uniform(.05,.3)),"iron")
                if k%2:
                    m.rail(p-Z*.082,p+Y*direction*rng.uniform(.31,.98)-Z*rng.uniform(.13,.56),
                           .112,.15,CORROSION)
    return skin


def deck_rails(m,rng,path,lean,broken_ends=(False,False),height=.91):
    top, mid = [], []
    for i,pt in enumerate(path):
        p = V(pt)
        tilt = V(lean)*rng.uniform(.26,1.11)+Z
        if (i==0 and broken_ends[0]) or (i==len(path)-1 and broken_ends[1]):
            tilt += V(lean)*4.1+Y*rng.uniform(-.62,.58)-Z*.57
        elif i in (4,8) and rng.random()>.53:
            tilt += V(lean)*2.74-Z*.19
        tip = p+tilt*height
        m.rod(p-.041*Z,tip,.036,fade(SALT,CORROSION,rng.random()*.83),n=5,caps=False)
        m.rod(p-.026*Z,p+.118*tilt,.062,CORROSION,n=5,caps=False)
        top.append(tip)
        mid.append(p.lerp(tip,.49))
    m.hose(top,.036,SALT,n=5,caps=True)
    m.hose(mid,.022,MILD_STEEL,n=4,caps=True)


def hull_outfit(m,rng,skin,aft):
    for side in (-1,1):
        path = [p[-1]-X*side*.073 for p in skin[side]]
        if not aft:
            path[0].x = side*.024
        deck_rails(m,rng,path,(.075*side,.02,0),(aft,not aft))
        # Bronze-rimmed deadlights and recessed hawse pipes.
        sites = [5.63,6.71,7.79,8.87,9.95] if aft else [-5.15,-4.12,-3.09,-2.06,-1.06]
        for i,y in enumerate(sites):
            v = normal_at(y,.766,side)
            p = hull(y,.766,side)+v*.016
            ring(m,p+v*.027,v,.204,.146,.055,fade(CORROSION,SALT,.43),"iron",12)
            m.rod(p,p+v*.031,.151,PANE if i!=2 else BOOT,"glass",12)
            if (i==1 and aft) or (i==3 and not aft):
                m.rod(p+v*.034-.097*Y,p+v*.034+.097*Y,.024,LAMP,"emergency",6)
            for y0 in (-.084,.106):
                oxidation(m,rng,y+y0,.735,side,.068,rng.uniform(.077,.205))
        if not aft:
            v = normal_at(-12.67,.666,side)
            p = hull(-12.67,.666,side)+v*.052
            ring(m,p,v,.284,.178,.145,MILD_STEEL,"iron",14)
            m.rod(p-v*.052,p+v*.046,.185,CABLE,"iron",14)
            # A jammed anchor with a split stock and a pair of upturned flukes.
            u = unit(Z.cross(v))
            a = p+v*.112
            b = a-Z*.975+v*.064+u*.185
            m.rod(a,b,.09,SLATE,n=7)
            m.hose([b-u*.48+Z*.18,b-u*.25,b-.09*Z,b+u*.25,b+u*.48+Z*.18],
                   .075,CORROSION,n=6)
            for s in (-1,1):
                m.poly([b+u*.22*s,b+u*.5*s+Z*.125,b+u*.44*s+Z*.52],MILD_STEEL,"iron")
    if aft:
        end = skin[1][-1][-1]
        deck_rails(m,rng,[(end.x*t/3,end.y,end.z) for t in range(-3,4)],(0,.064,0),height=.84)
        # Kort-nozzle stern gear, rudder heel and bilge skegs under the counter.
        for side in (-1,1):
            p = V((1.36*side,13.17,.986))
            m.rod(p-Y*2.03+Z*.159,p+Y*.28,.172,BOOT,n=10)
            ring(m,p,Y,.774,.673,.38,CORROSION,"iron",18)
            m.rod(p-Y*.15,p+Y*.23,.151,BRIGHT_RUST,n=10)
            for i in range(4):
                d = Matrix.Rotation(i*pi/2,3,'Y')@X
                q = Y.cross(d)
                m.poly([p+d*r+q*o+Y*t for r,o,t in
                        ((.11,-.052,-.018),(.44,-.134,-.062),(.632,-.018,.01),
                         (.585,.186,.082),(.28,.095,.05),(.12,.056,.026))],BRIGHT_RUST,"iron")
            pts = [p+Y*u+Z*v-X*.049 for u,v in ((.34,-.64),(.34,.48),(.94,.52),(.78,-.56))]
            m.prism(pts[::-1],.098*X,REDLEAD,"shell")
            neck = p+Y*.53+Z*.927
            m.rod(p+Y*.53+Z*.36,neck,.108,BOOT,n=8)
            m.rod(neck,p-Y*.32+Z*1.1,.123,CORROSION,n=8)


def bulkhead(m,rng,aft):
    """Deep split, seen from outside and from a pilot entering the exposed stern."""
    d, cut, rear = (-1,3.42,5.14) if aft else (1,.08,-1.46)
    forward = Y*d
    # Inner plating and a ribcage of exposed webs. Do not cap the tear at the outer edge.
    contour = [hull(rear,t,s)-X*.11*s for s,ts in
               ((1,DRAUGHT[::2]),(-1,DRAUGHT[::-2])) for t in ts]
    m.poly(contour if aft else contour[::-1],BOOT,"iron")
    for side in (-1,1):
        pos = [hull(rear,t,side)-X*.17*side+forward*.21 for t in DRAUGHT[1:]]
        m.hose(pos,.108,MILD_STEEL,n=5)
        # Exposed C-channel ribs between the deck edge and the split keel.
        pt = [V((side*x,rear+d*.6,z)) for x,z in
              ((.22,.19),(1.7,.27),(2.86,.92),(3.31,1.58),(3.69,2.7),(3.82,4.16))]
        m.hose(pt,.092,CORROSION,n=5,caps=True)
        for k in range(3):
            a = V((side*(2.82+k*.34),rear,.91+.88*k))
            b = a+forward*rng.uniform(1.09,2.26)-Z*rng.uniform(.04,.81)
            m.rail(a,b,.125,.176,tint(MILD_STEEL,.83))
            m.rail(b,b+forward*.25-Z*rng.uniform(.08,.39),.124,.115,CORROSION)
    # Exposed internal deck and a jagged floor edge.
    for j in range(2):
        z,w = ((.69,2.37),(2.34,3.497))[j]
        m.rail((-w,rear,z),(w,rear,z),.28,.17,CORROSION)
        for i in range(-4,4):
            x0,x1 = w*i*.25,w*(i+1)*.25
            out = V((0,cut+d*rng.uniform(-.35,.28),z-rng.uniform(.06,.46)))
            a,b = V((x0,rear,z)),V((x1,rear,z))
            p,q = out+X*x0,out+X*x1+Z*rng.uniform(-.24,.1)
            m.poly((a,b,q,p),tint(SLATE,rng.uniform(.74,1.23)),"deck")
            m.poly((p,q,q-Z*.116,p-Z*.116),CORROSION,"iron")
            if i%2==0:
                m.rail(a-.08*Z,p-.11*Z+forward*.28,.086,.123,BRIGHT_RUST)
        for i in range(-2,3):
            x = i*w*.43
            base = V((x,rear,z+.05))+forward*.23
            m.rail(base,base+Z*1.68,.106,.167,MILD_STEEL)
            m.rail(base+Z*.87,base+Z*1.61+X*.41,.086,.108,CORROSION)
            if (i+j)%2:
                p = base+Z*1.43-.42*X+forward*.093
                m.rail(p,p+.76*X,.068,.092,LAMP,"emergency")
    # Deep pressure-line runs and loose hoses. Several still hang from the middle deck.
    for i in range(5):
        x = rng.uniform(-3.19,3.26)
        p = V((x,rear,3.86))-forward*.028
        q = p+forward*rng.uniform(.928,1.838)
        depth = rng.uniform(.71,2.44)
        cord = [p,q,q+forward*.31-Z*.234,q+forward*.39+X*.18-Z*depth*.59,
                q+forward*.53+X*.37-Z*depth]
        m.hose(cord,.048 if i%2 else .067,CABLE if i%2 else CORROSION,n=5,caps=True)
    for z in (1.11,1.52,3.45):
        m.rod((-2.96,rear+d*.092,z),(3.14,rear+d*.092,z),.093,VERDIGRIS,n=7)
    for i in (-1,1):
        a = V((i*3.12,cut-.2*d,4.01))
        b = V((i*.71,cut+.16*d,3.89))
        sag(m,a,b,1.1 if i<0 else 2.34,.025,CABLE,9,drift=.34)
        for p in (a,b):
            m.rod(p,(p.x,rear,4.135),.054,SLATE,n=5)


def octagon(cx,cy,w,d,clip,z):
    """Deck plan, continuous chamfered corners from the breakwater to the wheelhouse."""
    return [V((cx+x,cy+y,z)) for x,y in ((clip-w,-d),(w-clip,-d),(w,clip-d),
            (w,d-clip),(w-clip,d),(clip-w,d),(-w,d-clip),(-w,clip-d))]


def cabin(m,cy,profile,col,mat="shell",cx=0.):
    rings = []
    for z,w,d,c,*tone in profile:
        row = [m.vert(p,tone[0] if tone else col) for p in octagon(cx,cy,w,d,c,z)]
        if rings:
            m.stitch(rings[-1],row,mat)
        else:
            m.face(row[::-1],mat)
        rings.append(row)
    m.face(rings[-1],mat)


def hatch(m,pt,normal,col=SALT,window=True):
    # Vertical, dogged weathertight door with clipped corners and a dark neoprene seam.
    d = unit(normal)
    u = Z.cross(d)
    def shape(w,h,off):
        return [V(pt)+u*p.x+Z*p.y+d*off for p in octagon(0,0,w,h,.115,0)]
    m.poly(shape(.46,.831,.014),BOOT,"iron")
    m.prism(shape(.414,.783,.027),.039*d,col,"shell")
    for z in (-.53,.46):
        c = V(pt)+.077*d-u*.397+Z*z
        m.rod(c-.086*Z,c+.086*Z,.036,BRIGHT_RUST,n=6)
    if window:
        c = V(pt)+d*.081+Z*.34
        ring(m,c,d,.201,.145,.052,MILD_STEEL,"iron",12)
        m.rod(c-d*.012,c+d*.026,.149,PANE,"glass",12)
    c = V(pt)+d*.102+u*.17-Z*.013
    m.rod(c+u*.115,c-u*.08,.031,SLATE,n=6)


def ladder(m,foot,top,normal,steps):
    a,b = V(foot),V(top)
    u = unit(Z.cross(normal))
    for side in (-1,1):
        offset = u*side*.252
        m.hose([a+offset,b+offset,b+offset+Z*.39,b+offset+Z*.48-.137*normal,
                b+offset+Z*.48-.25*normal],.033,SALT,n=6,caps=True)
    for i in range(steps):
        p = a.lerp(b,(i+.54)/steps)
        m.rod(p-u*.25,p+u*.25,.023,CORROSION if i%3 else MILD_STEEL,n=5,caps=False)


def bridge_windows(m,rng):
    # Outward-canted glazing. Jagged glass shards surround real gaps in missing panes.
    cy = -5.19
    lo = octagon(0,cy,2.76,2.34,.644,7.17)
    hi = octagon(0,cy,2.981,2.64,.742,8.374)
    # A dark rear lining and scattered consoles stay visible through smashed panels.
    cabin(m,cy,[(7.135,1.77,1.51,.42),(8.377,1.55,1.6,.37)],BOOT,"iron")
    for i in range(8):
        n = [5,1,4,1,5,1,4,1][i]
        a,b = lo[i],lo[(i+1)%8]
        c,d = hi[i],hi[(i+1)%8]
        u = unit(b-a)
        axis = u.cross(Z)
        for j in range(n):
            p,q = a.lerp(b,j/n),a.lerp(b,(j+1)/n)
            r,s = c.lerp(d,j/n),c.lerp(d,(j+1)/n)
            m.rail(p-.045*Z,r+Z*.061,.102,.121,fade(SALT,CORROSION,rng.random()*.44),"shell",ref=u)
            def pane(f,g):
                return p.lerp(q,f).lerp(r.lerp(s,f),g)-axis*.038
            broken = (i,j) in ((0,1),(0,3),(1,0),(2,1),(2,2),(3,0),(4,4),(6,0),(6,3))
            if broken:
                for _ in range(3):
                    t = rng.random()*.78
                    m.poly([pane(t,0),pane(t+.23,0),pane(t+.071,rng.uniform(.12,.48))],PANE,"glass")
                m.poly([pane(.0,1),pane(.02,.327),pane(.241,.843),pane(.58,1)],PANE,"glass")
                m.poly([pane(.74,1),pane(.98,.57),pane(1.,1.)],SLATE,"glass")
                p1 = pane(.11,.39)-axis*.31
                p2 = pane(.89,.39)-axis*.31
                m.rail(p1-.076*Z,p2-.076*Z,.15,.19,SLATE)
                m.rail(p1,p2,.172,.045,LAMP,"emergency")
                pedestal = p1.lerp(p2,.5)-Z*.068
                m.rail(pedestal,(pedestal.x,pedestal.y,7.092),.218,.216,SLATE)
                if j==2:
                    m.rod(pane(.96,.071),pane(.43,.71)+axis*.24,.034,CORROSION,n=5)
            else:
                m.poly([pane(0,0),pane(1,0),pane(1,1),pane(0,1)],tint(PANE,rng.uniform(.69,1.54)),"glass")
            if i in (0,2,6) and (i+j)%3==0:
                m.rail(p.lerp(q,.08)+Z*.092,p.lerp(q,.92)+Z*.092,.049,.036,MILD_STEEL)
        m.rail(a,b,.168,.108,VERDIGRIS)
        m.rail(c,d,.12,.146,MILD_STEEL)
        if i in (0,2,6):
            for j in (0,2):
                m.rail(c.lerp(d,(j+.13)/n)+axis*.067-Z*.056,
                       c.lerp(d,(j+.92)/n)+axis*.067-Z*.056,.053,.051,LAMP,"emergency")


def wheelhouse(m,rng):
    # A bridge on wing platforms and the recessed lower science deck.
    cabin(m,-4.84,[(4.159,2.742,3.07,.454),(4.492,2.746,3.069,.454),
                   (4.557,2.698,3.026,.46,SALT),(6.272,2.643,2.981,.461,SALT)],VERDIGRIS)
    cabin(m,-4.86,[(6.212,3.195,3.276,.54),(6.328,3.433,3.428,.56),
                   (6.416,3.433,3.428,.56,MILD_STEEL),(6.48,3.357,3.361,.55,SLATE)],SALT)
    cabin(m,-5.19,[(6.443,2.68,2.296,.57),(6.594,2.69,2.3,.576,VERDIGRIS),
                   (7.12,2.76,2.34,.64,SALT),(7.2,2.779,2.372,.643,SALT)],VERDIGRIS)
    bridge_windows(m,rng)
    cabin(m,-5.19,[(8.363,3.035,2.715,.71),(8.516,3.103,2.785,.714),
                   (8.617,3.073,2.754,.71,MILD_STEEL),(8.695,2.909,2.657,.713,SLATE)],SALT)
    for side in (-1,1):
        v = X*side
        hatch(m,(2.706*side,-3.15,5.359),v,VERDIGRIS)
        for y in (-4.52,-5.62,-6.72):
            c = V((2.695*side,y,5.456))
            # Rectangular laboratory viewports have rolled surrounds and shutters.
            m.rail(c-.361*Y,c+.361*Y,.089,.694,BOOT)
            m.rail(c-.298*Y+v*.041,c+.298*Y+v*.041,.036,.554,PANE,"glass")
            m.rail(c-.38*Y+Z*.37,c+.38*Y+Z*.37,.185,.057,MILD_STEEL)
            if y==-5.62:
                m.rail(c+v*.078-.273*Y,c+v*.078+.273*Y,.031,.058,LAMP,"emergency")
        for y in (-7.24,-5.83,-4.37,-2.35):
            m.rail((side*2.63,y,5.77),(side*3.294,y,6.289),.093,.116,CORROSION)
        deck_rails(m,rng,[(side*3.28,y,6.49) for y in (-7.46,-6.22,-5.08,-3.82,-2.63,-2.18)],
                   (.057*side,0,0),height=.743)
        ladder(m,(3.32*side,-1.991,4.27),(3.53*side,-2.014,6.47),v,7)
        # White cylindrical liferaft canisters with contrasting shipping straps.
        mid = V((3.324*side,-6.375,4.81))
        m.profile(mid,Y,[(-.69,.12),(-.626,.247),(-.554,.283),(.554,.283),
                         (.626,.247),(.69,.12)],12,SALT,"shell")
        for t in (-.437,.437):
            m.rod(mid+Y*(t-.041),mid+Y*(t+.041),.305,BOOT,n=12,caps=False)
            m.rail(mid+Y*t-.19*Z,mid+Y*t-.49*Z,.28,.08,SALT)
        # Solid panels take a painted survey stripe and a recessed vent bank.
        m.rail((side*2.736,-7.08,6.872),(side*2.736,-3.302,6.872),.038,.168,HOIST,"shell")
        for y in (-5.86,-5.66,-5.46,-5.26,-5.06,-4.86):
            m.rail((side*2.77,y,6.77),(side*2.788,y,7.016),.046,.07,VERDIGRIS)
    hatch(m,(.476,-7.902,5.361),-Y)
    for x in (-1.718,-.879,1.684):
        c = V((x,-7.875,5.51))
        ring(m,c,-Y,.241,.173,.109,CORROSION,"iron",12)
        m.rod(c,c-Y*.069,.178,PANE,"glass",12)
    for side in (-1,1):
        m.rail((.14*side,-7.573,6.891),(1.96*side,-7.573,6.891),.035,.174,HOIST,"shell")
    # Access to the upper walkway and the forward brow.
    deck_rails(m,rng,[(x,-8.111,6.49) for x in (-2.8,-1.46,0.,1.46,2.8)],
               (0,-.066,0),height=.694)
    ladder(m,(-1.34,-1.627,6.486),(-1.4,-2.365,8.655),Y,7)


def windlass(m,center,radius,width):
    """Horizontal winch, exposed drum cheeks, brake and riveted stand."""
    c = V(center)
    r,w = radius,width*.5
    m.rod(c-X*(w+.17),c+X*(w+.17),r*.66,MILD_STEEL,n=14)
    for k in range(8):
        a = c+X*w*(k/4-1)
        m.rod(a,a+X*(w*.236),r*.78,fade(BOOT,CORROSION,.21+.16*(k%2)),n=14,caps=False)
    for sign in (-1,1):
        p = c+X*w*sign
        d = X*sign
        m.rod(p,p+.089*d,r*1.13,HOIST,n=14)
        m.rod(p+.09*d,p+.191*d,r*.452,CORROSION,n=10)
        m.rail(p+.129*d-.047*Z,p+.129*d-1.14*r*Z,.157,1.24*r,SLATE)
        for i in range(6):
            pt = p+.092*d+(Y*sin(tau*i/6)+Z*cos(tau*i/6))*r*.84
            rivet(m,pt,d,.034,SALT)


def capstan(m,p):
    m.profile(p,Z,[(-.13,.231),(.053,.215),(.102,.154),(.342,.144),
                   (.374,.208),(.43,.202),(.452,.157)],9,BOOT,"iron")
    m.rod(p+.431*Z,p+.462*Z,.142,CORROSION,n=8)


def foredeck(m):
    # Forecastle anchor windlass, twin fairleads, access hatch and chain running to the stem.
    windlass(m,(0,-10.545,sheer(-10.545)+.43),.421,1.43)
    for side in (-1,1):
        capstan(m,V((side*1.44,-11.13,sheer(-11.13))))
        capstan(m,V((side*2.38,-8.95,sheer(-8.95))))
        m.hose([V((side*(.445-.031*i),y,sheer(y)+.087))
                for i,y in enumerate((-10.46,-11.35,-12.36,-13.31,-13.71))],
               .057,BOOT,n=6)
        m.rod((side*.27,-13.04,sheer(-13.04)-.01),(side*.27,-13.04,sheer(-13.04)+.15),
              .103,MILD_STEEL,n=8)
        # Raised bow coaming and its drain slots.
        m.hose([hull(y,1.,side)-X*side*.07+Z*.132
                for y in (-14.35,-13.74,-12.9,-12.,-10.95,-9.7,-8.35)],.112,VERDIGRIS,n=5)
    cabin(m,-9.233,[(4.49,.988,.663,.17),(4.796,.987,.656,.168),
                    (4.875,.94,.608,.18,SALT)],VERDIGRIS)
    for x in (-.54,.54):
        m.rail((x,-9.64,4.89),(x,-8.785,4.89),.072,.073,MILD_STEEL)
    m.rod((0,-13.528,sheer(-13.528)),(-.274,-13.89,7.513),.053,CORROSION,n=6)
    m.rod((-.241,-13.858,7.275),(-.274,-13.89,7.52),.084,SALT,n=7)


def radar_tower(m):
    # Broken four-post mast. Lower braces remain upright while the upper truss has folded aft.
    base = V((-.26,-4.752,8.682))
    a,b,c,d = [base+X*x+Y*y for x,y in ((-.89,-.7),(.89,-.7),(.89,.7),(-.89,.7))]
    tilted = unit((.34,.611,.693))
    u = unit(Y.cross(tilted))
    v = tilted.cross(u)
    knuckle = base + Z*1.21
    for foot,s,t in ((a,-1,-1),(b,1,-1),(c,1,1),(d,-1,1)):
        mid = knuckle+X*s*.444+Y*t*.418
        m.rod(foot-.078*Z,mid,.096,SALT,n=7)
        m.rod(foot-.114*Z,foot+.18*Z,.142,CORROSION,n=7)
        upper = knuckle+tilted*2.16+u*s*.183+v*t*.197
        m.rod(mid,upper,.064,VERDIGRIS,n=7)
        m.rod(mid,knuckle+tilted*1.11-u*s*.224+v*t*.245,.041,MILD_STEEL,n=5)
        m.rod(upper,knuckle+tilted*1.11+u*s*.224-v*t*.245,.032,CORROSION,n=5)
    cross = knuckle+tilted*1.039
    m.rail(cross-u*2.34,cross+u*2.34,.177,.151,SALT)
    for sign in (-1,1):
        p = cross+u*sign*2.19
        m.rod(p,cross+u*sign*.23-tilted*.79,.041,MILD_STEEL,n=5)
        m.rod(p,p+tilted*.49,.051,BOOT,n=6)
        m.rod(p+tilted*.39,p+tilted*.559,.092,CORROSION,n=7)
        sag(m,p,(sign*2.765,-6.955,8.661),.43,.013,CABLE,9)
        sag(m,p,(sign*3.393,-.873,4.288),1.12,.018,SLATE,9)
    apex = knuckle+tilted*2.184
    m.profile(apex,tilted,[(-.141,.323),(.034,.355),(.13,.277),(.374,.252),(.447,.31)],
              12,IVORY,"shell")
    m.rail(apex+tilted*.511-u*1.338,apex+tilted*.511+u*1.338,.28,.205,SALT)
    m.rod(apex+tilted*.434,apex+tilted*1.52,.044,CORROSION,n=7)
    m.rod(apex+tilted*1.22,apex+tilted*1.517,.083,SLATE,n=6)
    m.rod(apex+tilted*1.485,apex+tilted*1.603,.074,LAMP,"emergency",8)
    # Offset satellite transceiver, a pinched radome on a bolted foot.
    p = V((-1.659,-5.042,8.611))
    m.profile(p,Z,[(0.,.319),(.11,.351),(.21,.24),(.42,.25),(.455,.444),
                   (.633,.494),(.84,.442),(.963,.28),(1.036,.11)],14,IVORY,"shell")
    m.rod(p+.51*Z,p+.577*Z,.479,SLATE,n=14,caps=False)
    # Roof floodlights and paired extensible VHF antennas.
    for sign in (-1,1):
        p = V((sign*2.02,-7.193,8.606))
        q = p + Z*.396
        direction = unit((sign*.36,-1,-.24))
        m.rod(p,q,.088,BOOT,n=7)
        m.profile(q,direction,[(-.198,.142),(.044,.201),(.212,.198),(.229,.171),
                               (.168,.143)],11,MILD_STEEL,"iron")
        m.rod(q+.16*direction,q+.201*direction,.148,SLATE,"glass",11)
        p = V((sign*2.396,-3.955,8.637))
        mid = p + Z*1.24
        m.rod(p,mid,.05,CORROSION,n=6)
        m.rod(mid,mid+Z*1.058+Y*.241+X*.41*sign,.022,SALT,n=5)
    # Twin exhaust stacks emerge through the aft superstructure, with sooted open bores.
    for sign in (-1,1):
        p = V((sign*1.79,-2.238,6.41))
        tip = p + V((sign*.086,.388,2.78-.57*(sign>0)))
        d = unit(tip-p)
        m.rod(p,tip,.242,VERDIGRIS,n=12)
        m.rod(tip-.557*d,tip,.261,BOOT,n=12)
        ring(m,tip+.146*d,d,.279,.216,.337,MILD_STEEL,"iron",12)
        m.rod(tip,tip+.082*d,.213,CABLE,n=10)
        m.rod(tip-.89*d,tip-.762*d,.253,HOIST,n=12,caps=False)
    # Loose cable, snapped where it once ran aft across the bay.
    sag(m,apex,(2.36,-1.86,6.74),1.08,.023,CABLE,10)


def helideck(m):
    center = V((0,9.037,0))
    def p(x,y):
        y += center.y
        return V((x,y,sheer(y)+.025))
    # Weathered landing target, broken into independent sections on the buckled deck.
    for i in range(48):
        if i in (2,15,26,27,44):
            continue
        a,b = i*tau/48,(i+.972)*tau/48
        m.poly([p(r*cos(t),r*sin(t)) for r,t in
               ((2.46,a),(2.643,a),(2.643,b),(2.46,b))],SALT,"shell")
        if i%3==0:
            m.poly([p(r*cos(t),r*sin(t)) for r,t in
                   ((2.76,a),(2.91,a),(2.91,b),(2.76,b))],HOIST,"shell")
    stencil(m,"H",p,2.56,HOIST,"shell",.64,.168)
    for sign in (-1,1):
        for y in (5.37,12.12):
            capstan(m,V((sign*2.742,y,sheer(y))))
        # Disused crash-bar mounts and perforated gutter beside the landing zone.
        m.rail((3.686*sign,6.045,4.336),(3.636*sign,11.075,4.369),.112,.089,VERDIGRIS)
        for i in range(10):
            x = 3.439*sign
            y = 6.283+i*.47
            m.rail((x,y,sheer(y)+.028),(x,y+.221,sheer(y)+.028),.123,.027,SALT,"shell")


def gantry(m,rng):
    # Seized A-frame lying across the aft pad. Joint and cable geometry is modelled on both sides.
    header = V((-.392,12.496,7.875))
    windlass(m,(.063,5.36,4.98),.609,2.54)
    for side in (-1,1):
        base = V((side*3.099,6.042,4.73))
        end = header+X*side*2.318+Z*side*.34
        axis = unit(end-base)
        across = unit(axis.cross(X))
        # Thick triangular bearing plates carry a through pin.
        for dx in (-.207,.207):
            pts = [base+X*(dx-.042)+Y*y+Z*z for y,z in
                   ((-.44,-.53),(.49,-.53),(.272,.151),(.073,.276),(-.183,.247))]
            m.prism(pts,X*.083,VERDIGRIS,"iron")
        m.rod(base-X*.36,base+X*.36,.219,MILD_STEEL,n=12)
        m.rod(base+X*side*.358,base+X*side*.442,.147,CORROSION,n=10)
        m.rail(base,end,.347,.464,HOIST,"shell",ref=across)
        # Parallel box-chord and the web of diagonal braces, all bent with the arm.
        c, d = base.lerp(end,.159)+across*.71, end+across*.284
        m.rail(base,c,.139,.164,CORROSION)
        m.rail(c,d,.186,.174,HOIST,"shell")
        for i in range(6):
            u = c.lerp(d,(i+.5)/6)
            for v in (i/6,(i+1)/6):
                m.rod(u,base.lerp(end,.159+.841*v),.044,MILD_STEEL,n=5,caps=False)
        for q in (.13,.363,.587,.828,.965):
            p = base.lerp(end,q)
            m.rail(p-axis*.068,p+axis*.068,.388,.518,SLATE if q!=.363 else SALT,
                   ref=across)
        # The piston sleeves and polished exposed rams are separate surfaces.
        foot = V((side*3.263,8.697,4.333))
        pivot = base.lerp(end,.62)-Z*.14
        mid = foot.lerp(pivot,.58)
        m.rod(foot,mid,.163,CORROSION,n=10)
        m.rod(mid,pivot,.095,MILD_STEEL,n=9)
        m.rod(foot-X*.24,foot+X*.24,.16,BOOT,n=9)
        m.rod(pivot-X*.25,pivot+X*.25,.142,SALT,n=9)
        sag(m,foot+X*side*.14,pivot+X*side*.2,.57,.033,CABLE,8,.16*side)
        # Seized top sheaves, flanges, rigging wires and the swinging hook.
        m.rod(end-X*.362,end+X*.362,.221,BOOT,n=12)
        ring(m,end,X,.359,.216,.247,CORROSION,"iron",14)
        for dx in (-.117,.117):
            m.rod(end+X*(dx-.026),end+X*(dx+.026),.379,HOIST,n=14,caps=False)
        sag(m,(side*1.098,5.42,5.31),end+Z*.31,.74,.031,CABLE,11,side*.24)
        sag(m,end+Z*.19,(side*2.43,12.991,4.44),.39,.022,CABLE,8)
    m.rail(header-X*2.571-Z*.365,header+X*2.571+Z*.365,.38,.417,HOIST,"shell")
    for i in range(-6,7):
        a = header+X*(i*.28)+Z*(i*.041)
        m.rail(a-X*.049,a+X*.052,.397,.426,BOOT)
    m.rod(header-X*.431,header+X*.431,.348,BRIGHT_RUST,n=12)
    for dx in (-.277,.277):
        p = header+X*dx
        m.rod(p-X*.052,p+X*.052,.409,MILD_STEEL,n=14)
        m.rod(p+Y*.318,p+Y*.32-Z*1.432,.038,CABLE,n=5)
    hook = header+Y*.32-Z*1.461
    m.rod(hook-X*.329,hook+X*.329,.29,HOIST,n=11)
    m.hose([hook-X*.043,hook-Z*.395,hook+X*.193-Z*.562,hook+X*.359-Z*.457,
            hook+X*.39-Z*.269],[.092,.084,.073,.054,.018],CORROSION,n=7,caps=True)


def shipwreck_traces(m,skin,aft):
    rng = Random(4703 if aft else 4702)
    for side in (-1,1):
        # Scale colonies grow from the iron fasteners and the lower waterline.
        for y in ((5.1,6.14,7.32,9.9,11.32,12.5) if aft else (-12.,-10.9,-8.35,-6.9,-4.86,-2.33)):
            for t in (.425,rng.choice((.308,.524,.587,.609))):
                for _ in range(3):
                    a,b = y+rng.uniform(-.16,.19),t+rng.uniform(-.028,.033)
                    normal = normal_at(a,b,side)
                    p = hull(a,b,side) - normal*.016
                    r = rng.uniform(.025,.085)
                    c = fade(lin("646450"),lin("bd9364"),rng.random()**2)
                    m.profile(p,normal,[(0,r),(.77*r,r*.71),(1.02*r,r*.32,SLATE)],
                              5,c,"deck",smooth=False,caps=False)
        if not aft:
            # Faded life ring and four canvas straps wired to the wing guard.
            pivot = V((side*3.412,-3.521,6.894))
            for i in range(20):
                a,b = tau*i/20,tau*(i+1)/20
                p,q = pivot+.324*(Y*cos(a)+Z*sin(a)),pivot+.324*(Y*cos(b)+Z*sin(b))
                color = IVORY if i%5==0 else lin("d34519")
                m.hose([p,q],.079 if i%5==0 else .071,color,"shell",6)
            for t in (-.32,.32):
                p = pivot+Y*t
                m.rod(p,p-X*side*.165,.038,CORROSION,n=5)
            sag(m,pivot-.32*Y,pivot+.32*Y,.467,.017,SALT,8,.037*side)
            # Louvered storm shutters on the accommodation deck.
            for y in (-4.08,-6.24):
                p = V((side*2.711,y,5.143))
                for j in range(6):
                    q = p+Z*j*.071
                    m.rail(q-Y*.084,q+Y*.084,.05,.031,SLATE)
        # Torn steel with a second fold on the exposed, light-catching side.
        edge = skin[side][0 if aft else -1]
        for j in (3,8,11):
            d = -1 if aft else 1
            a,b = edge[j],edge[j+1]
            k = .41 if j==8 else .72
            p = a+V((side*k,d*.455,-.096))
            q = b+V((side*(k+.113),d*.368,-.143))
            s = p.lerp(q,.42)+V((side*.163,d*rng.uniform(.16,.55),-.51))
            m.poly((a,p,q,b),VERDIGRIS if j>6 else REDLEAD,"shell")
            m.poly((p,s,q),fade(CORROSION,MILD_STEEL,.2),"shell")
            m.hose([b,q,s,p,a],.024,BRIGHT_RUST,n=4)
    if not aft:
        # Corroded wheelhouse roof gratings, inspection lids, vents and their narrow drains.
        for x in (-1.59,1.594):
            c = V((x,-6.24,8.691))
            m.rail(c-Y*.46,c+Y*.46,.647,.059,VERDIGRIS)
            for j in range(9):
                p = c+Y*(j-4)*.091+Z*.062
                m.rail(p-X*.246,p+X*.246,.052,.056,MILD_STEEL)
        for side in (-1,1):
            m.hose([(.145*side,-5.6,8.715),(.39*side,-6.582,8.715),
                    (.39*side,-7.059,8.715),(1.92*side,-7.193,8.715)],
                   .026,CABLE,n=5)


def wreck():
    rng, m = Random(87821), Mesh()
    for aft in (False, True):
        start = len(m.p)
        # Different lists, pitch and yaw, with a sheared offset between the two pieces.
        pivot = V((0,8.53 if aft else -6.02,0))
        frame = (Matrix.Translation(pivot+V((-.34 if aft else 0.,.093 if aft else 0.,0.)))
                 @ Matrix.Rotation(radians(6.8 if aft else 0.),4,'Z')
                 @ Matrix.Rotation(radians(-9.6 if aft else 5.7),4,'Y')
                 @ Matrix.Rotation(radians(-3.1 if aft else -1.79),4,'X')
                 @ Matrix.Translation(-pivot))
        with m.frame(frame):
            skin = shell_bands(m,rng,aft)
            hull_outfit(m,rng,skin,aft)
            shipwreck_traces(m,skin,aft)
            bulkhead(m,rng,aft)
            if aft:
                helideck(m)
                gantry(m,rng)
            else:
                foredeck(m)
                wheelhouse(m,rng)
                radar_tower(m)
        sink = min(p.z for p in m.p[start:])
        for p in m.p[start:]:
            p.z -= sink
    # Loose umbilicals are the last physical connection between the sections.
    for side in (-1,1):
        sag(m,(side*2.67,.0,3.46),(side*2.83,4.21,3.39),1.935,.044,CABLE,12,.31*side)
        sag(m,(side*2.99,-.058,2.911),(side*2.75,4.027,3.12),2.16,.032,CORROSION,12,.22*side)
    return m.finish(CONFIG["wreck"][1],length=28.)


def wreck_set(models):
    at, aim, w = (32.98,-21.18,13.28),(-.61,-2.26,5.56),31.36
    scene = setup_camera("wreck",at,aim,w,blue=.33,focus=.38,mist=1.21)
    shot_instance(models["wreck"],(0,0,0))
    seabed(at,aim,w,181)
    for pos,sc,yaw in [((-20.6,-18.3,-1),1.24,123),((-30.6,-3.18,-2.),1.42,73),
                       ((-16.2,18.8,-1),1.36,185),((-9.9,22.8,-1),.6,26)]:
        shot_instance(models["spire"],pos,sc,yaw)
    light((9.6,-12.82,16.18),(1.,-6.75,4.8),(.78,.94,1.),4850,7.5)
    light((-10.35,-.44,18.14),(-1.,-2.,6.),(.12,.65,1.),10700,6.7)
    light((6.7,10.94,14.62),(1.26,7.21,4.22),(.42,.69,1.),4280,7)
    light((12.4,-1.69,6.91),(1.2,2.52,2.47),(.55,.72,1.),1510,6)
    light((12.5,-12.44,6.24),(2.1,-11.29,2.41),(.79,.91,1.),2100,1.84,'SPOT')
    light((1.11,-6.82,7.6),None,(1.,.229,.054),44,.39,'POINT')
    light((1.28,3.12,2.29),None,(1.,.183,.039),106,.49,'POINT')
    light((-1.75,.021,2.59),None,(1.,.196,.05),32,.42,'POINT')
    return scene


BUILDERS = {"wreck": wreck, "vent": vent, "beacon": beacon, "spire": spire, "arch": arch}
SETS = {
    "wreck": (wreck_set, ("wreck","spire")),
    "vent": (vent_set, ("vent","beacon")),
    "geology": (geology_set, ("spire","arch")),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", nargs="+", choices=CONFIG, default=list(CONFIG))
    parser.add_argument("--renders", nargs="+", choices=SETS, default=list(SETS))
    parser.add_argument("--no-export", action="store_true")
    parser.add_argument("--no-render", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else [])
    exports = [] if args.no_export else args.models
    shots = [] if args.no_render else args.renders
    required = set(exports)
    for shot in shots:
        required.update(SETS[shot][1])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    TILES.clear()
    MATERIALS.clear()
    models = {}
    for key,build in BUILDERS.items():
        if key in required:
            models[key] = build()
            if key in exports:
                export_model(key,models[key])
    for obj in models.values():
        obj.hide_render = True
    for shot in shots:
        scene = SETS[shot][0](models)
        render_locked(scene)
        for obj in list(bpy.context.scene.objects):
            if obj not in models.values():
                bpy.data.objects.remove(obj,do_unlink=True)


if __name__ == "__main__":
    main()

