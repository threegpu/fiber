"""Build the ThreeGPU mark as an impossible object and export it as a GLB.

Blender 5.2, bpy only. Run headless:  blender -b --python docs/brand/build_mark.py
or paste into Blender (the MCP runs it in the open session). Set THREEGPU_MARK_OUT to
choose the GLB path; it defaults to ThreeGPU_Mark.glb beside this script.

The four facets come from threegpu-mark.svg. Seen from the front orthographic camera
they draw the 2D mark exactly, because each slab is pushed straight back along the view
axis. Depth keeps falling as you walk round the triangle: three joints meet, and the
loop can't close, so the fourth joint (bottom-left) hides one jump.

The outline clipping and gradient code come from ChatGPT (Sol)'s first draft.

Reproducible geometry, not bytes: two runs write the same triangles, positions and colours,
but Blender 5.2's glTF exporter orders the triangle indices differently each run (checked
2026-10-18; not Python's hash seed). Compare builds by geometry, not with cmp.
"""
import bpy, bmesh, math, os
from mathutils import Vector

try:
    _HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:  # pasted into Blender, or run over the MCP
    _HERE = os.path.expanduser("~/Sites/threegpu/docs/brand")
OUT = os.environ.get("THREEGPU_MARK_OUT") or os.path.join(_HERE, "ThreeGPU_Mark.glb")

S = 4.0 / 512.0      # SVG units to metres: the mark is about 3.3 wide
THICKNESS = 0.05     # slab depth, along +Y (away from the viewer)
SCENE = "ThreeGPU Mark"

# SVG coordinates, y down. Order: the walk round the triangle.
FACETS = {
    "Left":   [(120, 45), (265, 210), (205, 255), (40, 475)],
    "Top":    [(120, 45), (465, 180), (300, 305), (265, 210)],
    "Right":  [(465, 180), (410, 370), (300, 305)],
    "Bottom": [(410, 370), (40, 475), (205, 255), (300, 305)],
}
GRADIENTS = {
    "Left":   ((70, 170), (230, 270), [(0, "00dff5"), (1, "0766ed")]),
    "Top":    ((185, 65), (445, 260), [(0, "4be9ff"), (.48, "3867f5"), (1, "bd22f1")]),
    "Right":  ((305, 315), (470, 190), [(0, "4513a9"), (1, "e32af1")]),
    "Bottom": ((155, 265), (330, 455), [(0, "00876e"), (.55, "00cfa5"), (1, "42f5db")]),
}

# Depth (Blender Y; negative is toward the viewer) is fixed at three points of the Left
# facet, then each later facet shares an edge with the previous one and adds one point.
# The Bottom facet reaches the bottom-left corner at -0.8 while Left sits there at +0.2:
# that is the hidden jump (1.0). These values keep every facet's tilt gentle (steepest
# slope 0.21); the first try (-0.15/0.45 and -0.45/-0.75/-1.0) tilted Bottom at 0.89.
LEFT_DEPTHS = {(120, 45): 0.0, (265, 210): -0.2, (40, 475): 0.2}
CHAIN = [  # (facet, shared edge with the previous facet, extra point, its depth)
    ("Top",    ((120, 45), (265, 210)), (465, 180), -0.15),
    ("Right",  ((465, 180), (300, 305)), (410, 370), -0.3),
    ("Bottom", ((410, 370), (300, 305)), (40, 475), -0.8),
]

def to_xz(p):
    return ((p[0] - 256) * S, (256 - p[1]) * S)

def plane_through(points):
    """Y = a*X + b*Z + c through three (svg_point, depth) pairs."""
    (p1, y1), (p2, y2), (p3, y3) = [(to_xz(p), y) for p, y in points]
    m = [[p1[0], p1[1], 1], [p2[0], p2[1], 1], [p3[0], p3[1], 1]]
    det = lambda a: (a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
                     - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
                     + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]))
    d = det(m)
    if abs(d) < 1e-12:
        raise RuntimeError("degenerate plane")
    rhs = [y1, y2, y3]
    sol = []
    for col in range(3):
        mm = [row[:] for row in m]
        for r in range(3):
            mm[r][col] = rhs[r]
        sol.append(det(mm) / d)
    return tuple(sol)

def depth(plane, p):
    x, z = to_xz(p)
    return plane[0] * x + plane[1] * z + plane[2]

def solve_planes():
    planes = {"Left": plane_through(list(LEFT_DEPTHS.items()))}
    prev = "Left"
    for name, (e1, e2), extra, y in CHAIN:
        planes[name] = plane_through([(e1, depth(planes[prev], e1)),
                                      (e2, depth(planes[prev], e2)),
                                      (extra, y)])
        prev = name
    return planes

# ---- Sol's first draft: outline, clipping, gradients -----------------
def bezier_quad(p0, p1, p2, n=8):
    return [((1-t)**2*p0[0]+2*(1-t)*t*p1[0]+t*t*p2[0],
             (1-t)**2*p0[1]+2*(1-t)*t*p1[1]+t*t*p2[1]) for t in (i/n for i in range(1, n+1))]

# M115 57 Q118 43 133 50 L449 174 Q470 181 461 197 L417 359 Q415 371 400 374 L56 471 Q35 481 43 456 Z
OUTLINE = [(115., 57.)]
OUTLINE += bezier_quad((115, 57), (118, 43), (133, 50)) + [(449., 174.)]
OUTLINE += bezier_quad((449, 174), (470, 181), (461, 197)) + [(417., 359.)]
OUTLINE += bezier_quad((417, 359), (415, 371), (400, 374)) + [(56., 471.)]
OUTLINE += bezier_quad((56, 471), (35, 481), (43, 456))

def signed_area(poly):
    return sum(p[0]*q[1]-q[0]*p[1] for p, q in zip(poly, poly[1:]+poly[:1]))/2

def cross(a, b, p):
    return (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0])

def point_in_tri(p, a, b, c):
    v1 = cross(a, b, p); v2 = cross(b, c, p); v3 = cross(c, a, p)
    return not ((v1 < -1e-8 or v2 < -1e-8 or v3 < -1e-8) and (v1 > 1e-8 or v2 > 1e-8 or v3 > 1e-8))

def triangulate_polygon(poly):
    ids = list(range(len(poly)))
    sign = 1 if signed_area(poly) > 0 else -1
    tris = []
    for _ in range(len(poly)*len(poly)):
        if len(ids) <= 3:
            break
        for j in range(len(ids)):
            ia, ib, ic = ids[j-1], ids[j], ids[(j+1) % len(ids)]
            a, b, c = poly[ia], poly[ib], poly[ic]
            if sign*cross(a, b, c) <= 1e-9:
                continue
            if any(point_in_tri(poly[k], a, b, c) for k in ids if k not in (ia, ib, ic)):
                continue
            tris.append((a, b, c)); ids.pop(j); break
        else:
            raise RuntimeError("ear clipping failed")
    if len(ids) == 3:
        tris.append(tuple(poly[i] for i in ids))
    return tris

OUTLINE_TRIS = triangulate_polygon(OUTLINE)

def convex_intersection(subject, clipper):
    sign = 1 if signed_area(list(clipper)) > 0 else -1
    result = list(subject)
    for a, b in zip(clipper, list(clipper[1:])+[clipper[0]]):
        source = result; result = []
        if not source:
            break
        prev = source[-1]; pv = sign*cross(a, b, prev)
        for cur in source:
            cv = sign*cross(a, b, cur)
            if (pv >= -1e-8) != (cv >= -1e-8):
                t = pv/(pv-cv) if abs(pv-cv) > 1e-12 else 0.0
                result.append((prev[0]+t*(cur[0]-prev[0]), prev[1]+t*(cur[1]-prev[1])))
            if cv >= -1e-8:
                result.append(cur)
            prev, pv = cur, cv
    return result

def srgb_to_linear(v):
    return v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4

def color_at(name, x, y):
    p, q, stops = GRADIENTS[name]
    dx = q[0]-p[0]; dy = q[1]-p[1]
    t = max(0., min(1., ((x-p[0])*dx+(y-p[1])*dy)/(dx*dx+dy*dy)))
    hexrgb = lambda h: [int(h[k:k+2], 16)/255 for k in (0, 2, 4)]
    for (ta, ca), (tb, cb) in zip(stops, stops[1:]):
        if t <= tb:
            f = max(0., min(1., (t-ta)/(tb-ta)))
            rgb = [v*(1-f)+w*f for v, w in zip(hexrgb(ca), hexrgb(cb))]
            return tuple(srgb_to_linear(v) for v in rgb) + (1.,)
    return tuple(srgb_to_linear(v) for v in hexrgb(stops[-1][1])) + (1.,)
# ---- end of Sol's draft ------------------------------------------------------------

def split_by_line(poly, p, d, t):
    """Split a convex polygon by the line where the gradient p -> p+d reaches t."""
    def side(v):  # gradient parameter minus t, scaled
        return (v[0]-p[0])*d[0] + (v[1]-p[1])*d[1] - t*(d[0]*d[0]+d[1]*d[1])
    below, above = [], []
    for a, b in zip(poly, poly[1:]+poly[:1]):
        sa, sb = side(a), side(b)
        (below if sa <= 0 else above).append(a)
        if (sa < 0 < sb) or (sb < 0 < sa):
            f = sa/(sa-sb)
            cut = (a[0]+f*(b[0]-a[0]), a[1]+f*(b[1]-a[1]))
            below.append(cut); above.append(cut)
    return [q for q in (below, above) if len(q) >= 3 and abs(signed_area(q)) > 1e-6]

def facet_polygons(name):
    """The facet clipped by the rounded outline, then cut along its gradient's stop lines
    (including where it clamps at 0 and 1). Inside each piece the colour is affine, so
    per-vertex colour follows the SVG gradient with few triangles. The shape is exact; the colour is
    exact at the vertices and along every cut, and between them the GPU blends linear colour where the
    SVG blends sRGB, a small difference."""
    p, q, stops = GRADIENTS[name]
    d = (q[0]-p[0], q[1]-p[1])
    pieces = []
    for tri in triangulate_polygon(FACETS[name]):
        for clip in OUTLINE_TRIS:
            piece = convex_intersection(tri, clip)
            if len(piece) >= 3 and abs(signed_area(piece)) > 1e-6:
                pieces.append(piece)
    for t, _ in stops:
        pieces = [part for piece in pieces for part in split_by_line(piece, p, d, t)]
    return pieces

def build_mesh(name, plane):
    polys = facet_polygons(name)
    bm = bmesh.new()
    col = bm.loops.layers.float_color.new("Col")
    verts = {}
    def vert(p):
        key = (round(p[0], 4), round(p[1], 4))
        if key not in verts:
            x, z = to_xz(p)
            verts[key] = (bm.verts.new((x, depth(plane, p), z)), p)
        return verts[key][0]
    for poly in polys:
        vs = [vert(p) for p in poly]
        if len(set(vs)) < 3:
            continue
        try:
            face = bm.faces.new(vs)
        except ValueError:  # a duplicate face from overlapping clip triangles
            continue
        for loop, p in zip(face.loops, [verts[(round(q[0], 4), round(q[1], 4))][1] for q in poly]):
            loop[col] = color_at(name, *p)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # Make the front faces point at the viewer (-Y).
    for f in bm.faces:
        if f.normal.y > 0:
            f.normal_flip()
    # Push a copy straight back along +Y: the front silhouette cannot move.
    ext = bmesh.ops.extrude_face_region(bm, geom=list(bm.faces))
    moved = [e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=moved, vec=Vector((0, THICKNESS, 0)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # Triangulate here with fixed methods: left to the exporter, n-gon splits vary between
    # runs, and the GLB must be the same bytes every time it is built.
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method="FIXED", ngon_method="EAR_CLIP")
    mesh = bpy.data.meshes.new("Facet_" + name)
    bm.to_mesh(mesh); bm.free()
    # The viewport and the glTF exporter read the active colour attribute.
    mesh.color_attributes.active_color = mesh.color_attributes["Col"]
    mesh.color_attributes.render_color_index = mesh.color_attributes.active_color_index
    for p in mesh.polygons:
        p.use_smooth = False
    return mesh

def material(name):
    mat = bpy.data.materials.get("Facet_" + name) or bpy.data.materials.new("Facet_" + name)
    mat.use_nodes = True
    nt = mat.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    attr = nt.nodes.new("ShaderNodeVertexColor"); attr.layer_name = "Col"
    bsdf.inputs["Roughness"].default_value = 0.3
    bsdf.inputs["Metallic"].default_value = 0.1
    nt.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat

def scene():
    sc = bpy.data.scenes.get(SCENE) or bpy.data.scenes.new(SCENE)
    for o in list(sc.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    # Drop the previous run's data so names stay stable (no Facet_Left.001).
    for m in [m for m in bpy.data.meshes if m.name.startswith("Facet_") and m.users == 0]:
        bpy.data.meshes.remove(m)
    for a in [a for a in bpy.data.actions if a.users == 0]:
        bpy.data.actions.remove(a)
    if bpy.context.window:
        bpy.context.window.scene = sc
    sc.frame_start, sc.frame_end = 1, 96
    return sc

def camera(sc, name, loc, rot, ortho):
    data = bpy.data.cameras.get(name) or bpy.data.cameras.new(name)
    data.type = "ORTHO" if ortho else "PERSP"
    if ortho:
        data.ortho_scale = 4.2
    obj = bpy.data.objects.new(name, data)
    obj.location = loc; obj.rotation_euler = rot
    sc.collection.objects.link(obj)
    return obj

def build():
    sc = scene()
    planes = solve_planes()
    root = bpy.data.objects.new("ThreeGPU_Mark", None)
    sc.collection.objects.link(root)
    mark_centre = Vector((0, 0, 0))
    stats = {}
    for i, name in enumerate(FACETS):
        mesh = build_mesh(name, planes[name])
        centre = sum((v.co for v in mesh.vertices), Vector()) / len(mesh.vertices)
        mesh.transform(__import__("mathutils").Matrix.Translation(-centre))
        mesh.materials.append(material(name))
        obj = bpy.data.objects.new("Facet_" + name, mesh)
        sc.collection.objects.link(obj)
        obj.parent = root
        obj.location = centre
        # Explode: out from the mark's centre in the picture plane, and apart in depth.
        out = Vector((centre.x, 0, centre.z)).normalized() * 0.6
        out.y = (-0.25, 0.25, -0.25, 0.25)[i] * 2
        obj.animation_data_create()
        for frame, loc in ((1, centre), (48, centre + out), (96, centre)):
            obj.location = loc
            obj.keyframe_insert("location", frame=frame)
        act = obj.animation_data.action
        track = obj.animation_data.nla_tracks.new()
        track.name = "explode"
        strip = track.strips.new("explode", 1, act)
        obj.animation_data.action = None
        stats[name] = {"verts": len(mesh.vertices), "faces": len(mesh.polygons)}
    sc.frame_set(1)
    camera(sc, "Front_Ortho", (0, -10, 0), (math.radians(90), 0, 0), True)
    camera(sc, "Reveal_34", (6.5, -7.5, 4.0), (math.radians(68), 0, math.radians(41)), False)
    sc.camera = sc.objects["Front_Ortho"]
    return sc, planes, stats

def export(sc):
    # Headless Blender has no window, so the active scene is never switched: bind it here,
    # or use_active_scene would export the default scene instead of the mark.
    with bpy.context.temp_override(scene=sc):
        bpy.ops.export_scene.gltf(
            filepath=OUT, export_format="GLB", use_active_scene=True, export_yup=True,
            export_normals=True, export_animations=True, export_animation_mode="NLA_TRACKS",
            export_cameras=False, export_lights=False, export_draco_mesh_compression_enable=False,
        )
    return os.path.getsize(OUT)

if __name__ == "__main__":
    _sc, _planes, _stats = build()
    _bytes = export(_sc)
    jump = depth(_planes["Left"], (40, 475)) - depth(_planes["Bottom"], (40, 475))
    print("THREEGPU_MARK", OUT, _bytes, "bytes", _stats, "bottom-left jump", round(jump, 3))
