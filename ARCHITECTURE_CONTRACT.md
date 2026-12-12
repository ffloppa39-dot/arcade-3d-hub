# AUTOBAHN APEX — Architecture & 3D Asset Contract

This document is the **single source of truth** for all agents working on AUTOBAHN APEX. Follow every coordinate, node name, material convention, file ownership boundary, and TypeScript interface strictly so all modules integrate cleanly on the first try.

---

## 1. Environment & Tools

- **Workspace root:** `/Users/bo/.t3/scratch/2026-12-12-73f335ff`
- **Blender 4.5.9 LTS:** `/Users/bo/Applications/Blender.app/Contents/MacOS/Blender`
  - **ALWAYS** invoke Blender headless:
    `/Users/bo/Applications/Blender.app/Contents/MacOS/Blender --background --python <script.py>`
  - **NEVER** run global `pkill Blender` while another agent may be running Blender. Instead, let your Blender subprocess exit cleanly (and if you must abort one, kill only your own child PID). Verify your own subprocess has exited cleanly before finishing.
  - **Draco export:** Supported natively via `bpy.ops.export_scene.gltf(..., export_format='GLB', export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6, export_yup=True)`.
  - **Draco decoders in browser:** Already copied to `public/draco/` (`draco_decoder.wasm`, `draco_wasm_wrapper.js`, etc.). Set `dracoLoader.setDecoderPath('./draco/')`.
- **Blender bundled Python (with numpy 1.26.4):** `/Users/bo/Applications/Blender.app/Contents/Resources/4.5/python/bin/python3.11`
- **FFmpeg 7.0.1:** `/Users/bo/Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac`
- **Playwright Chromium:** Pre-installed in `~/Library/Caches/ms-playwright/chromium-1223`.

---

## 2. Coordinate System, Scale & Units (CRITICAL)

- **Three.js / glTF standard (`export_yup=True`):**
  - **1 unit = 1 meter** (real-world dimensions!).
  - **Forward direction:** `+Z` in glTF / Three.js!
    - **Blender modeling convention:** Because Blender's glTF exporter maps Blender `(X, Y, Z)` with `export_yup=True` to glTF `(X, Z, -Y)`:
      - In Blender, build cars facing **`-Y` (front bumper at minimum Y, e.g. `Y = -2.52`, rear bumper at `+Y`, e.g. `Y = +2.52`)** so that in glTF/Three.js **front faces `+Z`**!
      - Left side of car (driver side in Germany/LHD) = `+X` in Three.js (`+X` in Blender). Right side = `-X` in Three.js (`-X` in Blender).
      - Ground contact = `Y = 0.0` in Three.js (`Z = 0.0` in Blender). The lowest point of all 4 tires MUST touch `Z = 0.0` in Blender (`Y = 0.0` in Three.js) with zero floating and zero sinking!
  - Let's double check Blender -> glTF (`export_yup=True`) axis transform:
    - Blender `+X` -> glTF `+X`
    - Blender `+Y` -> glTF `-Z`
    - Blender `-Y` -> glTF `+Z` (FORWARD!)
    - Blender `+Z` -> glTF `+Y` (UP!)
  - **Every 3D script MUST verify exported bounding box after export (or in Three.js) so that:**
    - `min.y ≈ 0.0` (tires on ground)
    - `max.z` = Front bumper, `min.z` = Rear bumper
    - Center `X ≈ 0.0`

---

## 3. 3D Vehicle Hierarchy & Node Naming Contract

All vehicle `.glb` files MUST follow this exact node naming so the runtime can steer front wheels, spin all 4 wheels without spinning calipers, tint body paint, tint rims/calipers, and toggle headlights/taillights/brake lights/blinkers dynamically!

### 3.1 Hero Car: Mercedes-AMG GT 63 S 4-Door Coupé
- **Output file:** `public/assets/models/mercedes_amg_gt63s.glb` (plus optional lighter LOD `public/assets/models/mercedes_amg_gt63s_lod1.glb` for Low preset if high-poly > 90k tris; target hero mesh 45k–85k triangles, smooth normals, crisp panel gaps, Draco compressed < 4 MB).
- **Real-world dimensions:**
  - Length: **5.05 m** (`Z` from `-2.525` rear to `+2.525` front)
  - Width (body without mirrors): **1.95 m** (with mirrors ~2.12 m)
  - Height: **1.44 m**
  - Wheelbase: **2.95 m** (Front axle at `Z = +1.475`, Rear axle at `Z = -1.475` in Three.js; i.e., `Y = -1.475` and `Y = +1.475` in Blender)
  - Track width (wheel center X): Front `±0.84 m`, Rear `±0.855 m`
  - Wheel radius: **0.355 m** (21-inch forged AMG rims, low-profile tires; axle height `Y = 0.355` in Three.js / `Z = 0.355` in Blender)
- **Required Node Names (exact case):**
  - `CarRoot` (root empty at `(0, 0, 0)`)
    - `BodyShell` (main painted bodywork with clearcoat)
    - `BodyTrim_Black` (gloss black trim, diffuser, splitter, window surrounds, mirror caps, wheel arch liners)
    - `BodyTrim_Chrome` (Panamericana vertical grille slats, Mercedes 3-pointed star emblem, exhaust tips, badging)
    - `Glass_Windows` (tinted cabin glass, slightly transparent so interior is clearly visible)
    - `Glass_HeadlightLens` (clear glass covers over multi-layer headlight housings)
    - `Glass_TaillightLens` (red-tinted clear covers over rear LED light guides)
    - `Interior` (dashboard, AMG steering wheel, bucket seats, center console, headliner, pillars)
    - `ActiveSpoiler` (rear deployable wing, pivot at hinge so runtime can raise it at >120 km/h!)
    - `Light_DRL` (front LED DRL eyebrows — always bright white emissive)
    - `Light_Headlight` (front projection beams — emissive white when headlights on)
    - `Light_Taillight` (rear LED light signature — emissive red)
    - `Light_Brake` (rear brake LEDs + center high-mount CHMSL strip — bright emissive red on braking)
    - `Light_Reverse` (rear white reverse lights)
    - `Light_Blinker_L`, `Light_Blinker_R` (amber turn signals front + rear + mirrors)
    - **Wheel Assemblies (CRITICAL FOR STEERING & NON-ROTATING CALIPERS!):**
      - `WheelPivot_FL` at `( +0.84, 0.355, +1.475 )` in Three.js
        - `WheelSpin_FL` (child at local `(0,0,0)`: contains Tire + Forged Rim + Lug bolts + Perforated Brake Rotor — spins around local `X`!)
        - `Caliper_FL` (sibling of `WheelSpin_FL` inside `WheelPivot_FL`: fixed brake caliper that steers with `WheelPivot_FL` but NEVER spins!)
      - `WheelPivot_FR` at `( -0.84, 0.355, +1.475 )`
        - `WheelSpin_FR`
        - `Caliper_FR`
      - `WheelPivot_RL` at `( +0.855, 0.355, -1.475 )`
        - `WheelSpin_RL`
        - `Caliper_RL`
      - `WheelPivot_RR` at `( -0.855, 0.355, -1.475 )`
        - `WheelSpin_RR`
        - `Caliper_RR`
- **Required Material Names (so Tuning UI can recolor live!):**
  - `Mat_BodyPaint` (metallic clearcoat paint)
  - `Mat_Rim` (forged alloy wheels)
  - `Mat_Caliper` (painted brake calipers)
  - `Mat_Glass` (tinted cabin windows)
  - `Mat_Headlight_Emissive`, `Mat_DRL_Emissive`, `Mat_Taillight_Emissive`, `Mat_Brake_Emissive`, `Mat_BlinkerL_Emissive`, `Mat_BlinkerR_Emissive`

### 3.2 Traffic Vehicles (5 Distinct Classes)
Output files in `public/assets/models/`:
1. `traffic_sedan.glb` (~4.80 m × 1.86 m × 1.44 m, wheelbase 2.86 m, wheel radius 0.34 m)
2. `traffic_suv.glb` (~4.85 m × 1.98 m × 1.72 m, wheelbase 2.90 m, wheel radius 0.39 m)
3. `traffic_hatchback.glb` (~4.30 m × 1.80 m × 1.46 m, wheelbase 2.64 m, wheel radius 0.32 m)
4. `traffic_coupe.glb` (~4.65 m × 1.88 m × 1.35 m, wheelbase 2.76 m, wheel radius 0.34 m)
5. `traffic_van.glb` (~5.15 m × 1.96 m × 1.98 m, wheelbase 3.20 m, wheel radius 0.36 m)

- Target triangle budget per traffic car: **10k–22k triangles** (smooth subdivided bodywork, real wheel wells, dark interior silhouette behind tinted windows, mirrors, grille, detailed 5/7-spoke wheels + brake discs, multi-element lights — NO boxy placeholders!).
- Required node names per traffic car:
  - `CarRoot`
  - `BodyShell` (uses material `Mat_BodyPaint` so traffic manager can assign varied metallic colors per car!)
  - `Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR` (centered at their exact axle centers so runtime can spin them around local `X`!)
  - `Light_Headlight`, `Light_Taillight`, `Light_Brake`, `Light_Blinker_L`, `Light_Blinker_R` (with matching material names `Mat_Headlight_Emissive`, `Mat_Taillight_Emissive`, `Mat_Brake_Emissive`, `Mat_BlinkerL_Emissive`, `Mat_BlinkerR_Emissive`).

### 3.3 Road Props & Foliage Models
Output files in `public/assets/models/props/`:
- `traffic_cone.glb` (0.75 m tall orange-white reflective highway cone, base at Y=0)
- `sign_narrow_right.glb` (German/European triangular warning sign "road narrows on right" on galvanized post, height 2.4 m, facing `-Z` so oncoming player moving `+Z` sees front face!)
- `sign_narrow_left.glb` (triangular warning sign "road narrows on left", height 2.4 m, facing `-Z`)
- `sign_speed_120.glb` (speed limit 120 sign on post, height 2.4 m, facing `-Z`)
- `sign_chevron.glb` (curved road / merge chevron board, height 1.8 m, facing `-Z`)
- `delineator_post.glb` (German Autobahn black/white Leitpfosten with orange/white reflectors, height 1.05 m)
- `tree_pine.glb` (layered realistic alpine spruce/pine tree, 14–18 m tall, Y=0 at trunk base, < 2,500 tris for fast instancing)
- `tree_birch.glb` (deciduous European birch/maple tree with realistic canopy clusters, 11–14 m tall, < 2,500 tris)
- `bush_alpine.glb` (roadside shrub cluster, 1.4 m tall, < 600 tris)

---

## 4. World, Road Spline & Biome Contract

- **Closed loop length:** ~8,400 m (8.4 km) smooth Catmull-Rom / cubic Hermite 3D spline with gentle elevation changes (up to +140 m alpine climb and sweep back down), sweeping high-speed curves (min radius ≥ 160 m so player can blast 220–300 km/h cleanly), and realistic road banking (superelevation up to 5°).
- **Road coordinate space `(s, d)`:**
  - `s ∈ [0, totalLength)` = arc-length distance along road centerline (wrapping modulo `totalLength`).
  - `d` = lateral offset from road centerline in meters:
    - **`d > 0` = RIGHT side of forward travel direction** (Wait — let's check right-handed frame so there is ZERO sign confusion!).
    - Define road frame at arc-length `s`:
      - `tangent T` = unit vector in direction of increasing `s` (forward)
      - `up U` = road surface normal (roughly `+Y`, tilted by banking)
      - `right R = normalize(cross(T, U))` — wait: in right-handed Three.js where `T = (0,0,1)` and `U = (0,1,0)`:
        - `cross((0,0,1), (0,1,0)) = (-1, 0, 0)` which IS screen-right when camera looks toward `+Z` from behind (`(0, y, -z)` looking at `(0, y, +z)`): camera forward is `+Z`, up is `+Y`, so `cameraRight = cross(+Z, +Y) = -X`!
        - YES! Verify: `T = (0,0,1)`, `U = (0,1,0)`, `R = T × U = (-1, 0, 0)`.
        - So for a car facing `+Z` (driver looks toward `+Z`):
          - **Right of driver = `-X` = `+R` (`d > 0`)**
          - **Left of driver = `+X` = `-R` (`d < 0`)**
      - Let's keep this crystal clear in `RoadFrame`:
        - `position(s, d) = centerline(s) + R * d`
        - **`d > 0` = Right side (forward travel lanes in right-hand traffic, like German Autobahn!)**
        - **`d < 0` = Left side (oncoming travel lanes!)**
- **Variable Lane Layout & Smooth Narrowings:**
  - Lane width = **3.75 m** (Autobahn standard).
  - **4-lane highway sections** (`lanesPerDir = 2`):
    - Forward lanes: fast/inner lane center `d = +1.875 m`, slow/outer lane center `d = +5.625 m`.
    - Oncoming lanes: fast/inner lane center `d = -1.875 m`, slow/outer lane center `d = -5.625 m`.
    - Total asphalt width = `15.0 m` (`d ∈ [-7.5, +7.5]`) + `1.75 m` paved shoulder each side (`halfRoadWidth = 9.25 m`).
  - **2-lane scenic highway sections** (`lanesPerDir = 1`):
    - Forward lane center: `d = +2.15 m`.
    - Oncoming lane center: `d = -2.15 m`.
    - Total asphalt width = `8.6 m` (`d ∈ [-4.3, +4.3]`) + `1.4 m` shoulder (`halfRoadWidth = 5.7 m`).
  - **Smooth Taper / Narrowing Transitions (at least 3 full 4→2 and 2→4 transitions around the 8.4 km loop!):**
    - Transition length = `160 m` smooth Hermite ramp of `halfAsphaltWidth(s)` and `outerLaneAvailable(s)`.
    - Placed automatically along each 4→2 narrowing:
      - Warning signs (`sign_narrow_right`) at `s_taper - 220 m` and `s_taper - 90 m` on right verge.
      - Row of reflective `traffic_cone` along the closing outer lane taper diagonal.
      - Guardrail smoothly hugs the new road edge.
      - Dashed merge arrows painted in road markings.
- **Biomes along the 8.4 km loop (smooth transitions):**
  1. `0–2200 m`: **Black Forest Highway (4-lane)** — dense towering pine & birch forest hugging both sides, dappled sunlight, fast sweepers.
  2. `2200–3600 m`: **First Narrowing (4→2) → Sunlit Alpine Meadows** — forest opens wide into lush green rolling fields, wildflowers, wooden fences, distant pine tree line and layered mountains ahead.
  3. `3600–5400 m`: **Alpine Pass Climb (2-lane → 4-lane climbing lane)** — rising grade with sweeping bends, dramatic rock cuts on one side, open valley & multi-layer snow-capped mountain vista on the other.
  4. `5400–6900 m`: **Highland Valley & Second Narrowing (4→2)** — mixed forest groves + open golden pastures, bridges/overlook feel, narrowing work-zone with cones & signs.
  5. `6900–8400 m`: **Autobahn Descent (2→4 expansion)** — fast sweeping descent through mixed forest back into the 4-lane start/finish straight.

---

## 5. TypeScript Module Ownership & Interfaces (`src/contracts.ts`)

Every agent writes ONLY inside their assigned directories to avoid merge conflicts:
- **Orchestrator (shared files):** `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `ARCHITECTURE_CONTRACT.md`, `src/contracts.ts`, `src/main.ts` (integration glue), `README.md`.
- **Agent-A (Hero 3D):** `blender/build_mercedes.py`, `blender/render_turntable.py`, `public/assets/models/mercedes_amg_gt63s.glb`, `blender/renders/mercedes_*.png`.
- **Agent-B (Traffic & Props 3D):** `blender/build_traffic.py`, `blender/build_props.py`, `public/assets/models/traffic_*.glb`, `public/assets/models/props/*.glb`, `blender/renders/traffic_*.png`, `blender/renders/props_*.png`.
- **Agent-C (Engine, Graphics & World):** `src/graphics/*`, `src/world/*`, `src/textures/*` (procedural high-res PBR canvas/data textures for asphalt, shoulders, grass, rock, road markings).
- **Agent-D (Physics, Traffic AI, Audio, Input, Tuning, UI):** `src/physics/*`, `src/traffic/*`, `src/audio/*`, `scripts/generate_audio.py`, `public/assets/audio/*`, `src/input/*`, `src/tuning/*`, `src/ui/*`.

All cross-module types live in `src/contracts.ts`. Do NOT modify `src/contracts.ts` without noting it; conform strictly to its exported interfaces.
