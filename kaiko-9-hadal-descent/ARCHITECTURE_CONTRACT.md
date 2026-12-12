# KAIKO-9: HADAL DESCENT — Architecture & 3D Asset Contract

**Project root:** `/Users/bo/.t3/scratch/2026-12-12-73f335ff/kaiko-9-hadal-descent`
(NEVER touch parent directory files belonging to AUTOBAHN APEX!)

---

## 1. Creative Vision & Core Gameplay
A dark, cinematic, atmospheric **3D Deep-Sea Submersible Expedition** in WebGL2 / Three.js (Desktop + Mobile):
- You pilot the experimental research submersible **KAIKO-9** descending through a dramatic 3-zone oceanic trench (**Depth 1,800 m -> 10,900 m** mapped linearly to World `Y` from `0 m` down to `-364 m`, scale `1 world meter = 25 ocean depth meters`, so `depthMeters = 1800 + Math.max(0, -worldY) * 25`):
  1. **Twilight Ridge (`Y = 0` to `-96`, Depth 1,800–4,200 m):** Cold abyssal blue-indigo water, steep basalt canyon walls, glowing giant jellyfish drifts, bioluminescent lanternfish shoals.
  2. **Midnight Wreckage (`Y = -96` to `-232`, Depth 4,200–7,600 m):** Near-total darkness pierced by KAIKO-9's volumetric twin floodlights and active 3D Sonar Pulse; home to the **sunken Nereus-4 research vessel**, basalt rock arches, and patrolled by the **Hadal Angler Leviathan**.
  3. **Hadal Rift (`Y = -232` to `-364`, Depth 7,600–10,900 m):** Extreme crushing pressure, erupting hydrothermal **Black Smoker vents** with glowing orange mineral fissures and rising thermal plumes, deepest black-box cores, and the abyssal floor.
- **Signature Visual Hook — Active 3D Sonar Pulse (`Space` / `PING`):**
  - Emits an expanding world-space cyan wireframe/topographic ring across ALL canyon terrain, basalt arches, the sunken wreck, vents, and beacons! Reveals geometry and pulses hidden black-box artifacts up to 260 m away in pitch-black depths!
- **Core Loop:**
  - Explore & descend through the trench, ping 3D Sonar, manage **Hull Integrity**, **Battery / Floodlights**, and **Noise/Stealth** (toggle **Silent Running `F`** to dim floodlights & quiet thrusters when the Leviathan hunts nearby!), approach & scan all **5 Black Box Data Cores** (auto-scans within 14 m over 2.5 s with visual scan beam & audio feedback), and ascend back to the **Extraction Beacon** at `Y = -12` (or continue Free Exploration!).

---

## 2. Environment, Tools & Blender Concurrency Rule
- **Blender 4.5.9 LTS:** `/Users/bo/Applications/Blender.app/Contents/MacOS/Blender --background --python <script.py>`
- **CRITICAL CONCURRENCY RULE (3 Blender agents run in parallel!):**
  - NEVER run global `pkill Blender` or `killall Blender`!
  - Before running Cycles CPU renders (`bpy.ops.render.render`), acquire an exclusive advisory lock on `blender/.render.lock` using Python's `fcntl.flock` so only one Cycles render runs at a time (preventing 16 GB RAM exhaustion!) and set `scene.render.threads_mode = 'FIXED'; scene.render.threads = 6`. Release lock immediately after rendering.
- **Draco GLB Export:** `export_format='GLB', export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6, export_yup=True`.
- **Blender Bundled Python (numpy 1.26.4):** `/Users/bo/Applications/Blender.app/Contents/Resources/4.5/python/bin/python3.11`
- **FFmpeg 7.0.1:** `/Users/bo/Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac`
- **Draco Decoders:** Already in `public/draco/` (`dracoLoader.setDecoderPath('./draco/')`).

---

## 3. Coordinate System & 3D Asset Contracts (CRITICAL)
- **Three.js / glTF standard (`export_yup=True`):**
  - 1 unit = 1 meter.
  - **Forward = `+Z`** in glTF / Three.js -> build facing **`-Y` in Blender**!
  - **Left = `+X`**, **Right = `-X`**, **Up = `+Y`** (Blender `+Z`).

### 3.1 Hero Submersible: `public/assets/models/kaiko9_sub.glb` (K-Agent-1)
- **Target:** 45k–75k tris, Draco GLB < 3.5 MB. NO blocky boxes! Sleek industrial-scientific hydrodynamic curves (inspired by *Triton 36000/2* + *Alvin* + *Nereus*).
- **Dimensions:** Length ~5.2 m (`Z ∈ [-2.6, +2.6]`), Width ~3.1 m (`X ∈ [-1.55, +1.55]`), Height ~2.45 m (`Y ∈ [-1.15, +1.30]`, center of pressure sphere near `(0, 0.15, 0.95)`).
- **Required Nodes (exact case):**
  - `SubRoot` (origin `(0, 0, 0)`)
    - `HullShell` (`Mat_HullPaint` — industrial submarine yellow/amber-ochre or graphite-titanium with clearcoat/metallic PBR so players can recolor in Upgrade Drawer!)
    - `HullFrame` (`Mat_TitaniumFrame` — matte dark titanium tubular crash cage, skids, ballast tanks, rear hydroplane stabilizer)
    - `AcrylicDome` (`Mat_AcrylicDome` — thick curved front pressure viewport dome, `FrontSide` so 1st-person cockpit view looking out is crystal clear!)
    - `CockpitInterior` — **rich 1st-person interior** visible from inside the pressure sphere: curved structural viewport ring, glowing amber/cyan console screens (sonar display, depth/pressure gauge, hull schematic), overhead switches, twin pilot grab handles, and separate **`Joystick_Main`** node (pivot at joystick base, tilts with pitch/yaw/throttle!).
    - **4 Vectored Thrusters with Spinning Propellers:**
      - `Thruster_FL`, `Thruster_FR`, `Thruster_RL`, `Thruster_RR` (shrouded Kort nozzles; pivot at mounting strut so runtime can tilt them with vertical thrust!)
        - Child inside each: `Prop_FL`, `Prop_FR`, `Prop_RL`, `Prop_RR` (5-blade brass/titanium hydro-propeller spinning around local `Z`!)
    - **Twin Articulated Manipulator Arms (visible at bottom of 1st-person dome view!):**
      - `Arm_L`, `Arm_R` (hydraulic robotic claws mounted under the front dome; pivot at shoulder mount so runtime can subtly animate/reach when scanning a Black Box!)
    - **Lighting Nodes & Materials:**
      - `Light_FloodMain` (`Mat_Floodlight_Emissive` — 4 high-intensity front LED floodlight pods on top brow bar)
      - `Light_NavPort` (`Mat_NavPort_Emissive` — red port beacon), `Light_NavStbd` (`Mat_NavStbd_Emissive` — green starboard beacon)
      - `Light_Strobe` (`Mat_Strobe_Emissive` — amber top strobe beacon)
      - `Light_ScanBeam` (anchor empty at front center `(0, -0.2, 2.55)` for artifact scan laser)
- **Required Renders (`blender/renders/`):**
  - `sub_front34.png`, `sub_rear34.png`, `sub_profile.png`, `sub_closeup.png`, AND **`sub_cockpit.png`** (from inside the acrylic sphere looking forward at the console, `Joystick_Main`, curved viewport frame, and front manipulator claws!). Report exact glTF `cockpitEye` `(x, y, z)` and look pitch!

### 3.2 Deep-Sea Fauna (K-Agent-2)
All organic sculpted Blender meshes (smooth subd/sculpt topology, ZERO geometric primitives!):
1. `public/assets/models/leviathan_angler.glb`:
   - Terrifying, majestic **16 m Hadal Angler Leviathan** (`Z` from `-8.0` tail to `+8.0` snout, center around `0,0,0`).
   - Required nodes: `LeviathanRoot`, `BodyMain`, `JawLower` (pivoted at jaw hinge so runtime opens/snaps jaws when lunging!), `TailMid` -> `TailFin` (pivoted so runtime swims with sinusoidal tail undulation!), `LureStalk` -> `LureBulb` (`Mat_Biolum_Lure` glowing cyan-amber bioluminescent lure!), `BiolumStripes` (`Mat_Biolum_Body`). Target 18k–32k tris, < 1.5 MB.
2. `public/assets/models/jellyfish_giant.glb`:
   - Graceful **5.5 m Bioluminescent Crown Jellyfish** (`Y` centered around 0).
   - Required nodes: `JellyRoot`, `Bell` (`Mat_JellyBell` translucent bioluminescent pink/cyan bell), `Tentacles` (`Mat_JellyTentacle` flowing organic tendrils). Target 6k–14k tris, < 600 KB.
3. `public/assets/models/abyss_fish.glb`:
   - Sleek **0.75 m Deep-Sea Lanternfish** for instanced glowing shoals. Target 800–1,800 tris, < 120 KB, with `Mat_FishBiolum` flank photophores.
- **Required Renders (`blender/renders/`):**
  - `leviathan_front34.png`, `leviathan_profile.png`, `fauna_showcase.png` (jellyfish + lanternfish + leviathan lure detail on dark abyssal backdrop).

### 3.3 Sunken Wreck, Vents, Artifacts & Canyon Geology (K-Agent-3)
1. `public/assets/models/wreck_research_vessel.glb`:
   - Dramatic **28 m broken deep-sea research vessel / seabed lab Nereus-4** resting on a tilted canyon shelf: curved riveted steel hull split open midship, bridge superstructure with shattered viewports, collapsed crane/antenna mast, helipad/deck railings, interior glowing emergency strips (`Mat_WreckEmergency`). Target 22k–38k tris, < 2.2 MB, bottom at `Y = 0`.
2. `public/assets/models/hydrothermal_vent.glb`:
   - Towering **14 m Black Smoker hydrothermal chimney cluster** with jagged layered mineral spires, smoking orifices, and glowing volcanic magma cracks at the base (`Mat_VentGlow`). Target 6k–14k tris, < 900 KB, base at `Y = 0`.
3. `public/assets/models/blackbox_beacon.glb`:
   - High-detail **1.4 m Armored Black Box Data Core** in yellow-orange titanium cage with shock struts, handle bars, status LEDs, and bright pulsing locator beacon (`Mat_BeaconGlow`). Target 4k–10k tris, < 450 KB, base at `Y = 0`.
4. `public/assets/models/rock_spire.glb` (~18 m jagged layered basalt spire, < 2,800 tris, base at `Y = 0`) and `public/assets/models/rock_arch.glb` (~32 m wide natural underwater basalt arch, < 4,000 tris, base at `Y = 0`).
- **Required Renders (`blender/renders/`):**
  - `wreck_hero34.png`, `vent_blackbox_closeup.png`, `geology_showcase.png`.

---

## 4. World Layout & Fixed Landmarks (SHARED TRUTH)
The abyssal trench runs along a grand winding S-curve descending canyon centered around `(x, y, z)` within `X ∈ [-240, +240]`, `Z ∈ [-420, +420]`, `Y ∈ [-364, 0]`:
- **Start & Extraction Point:** `(0, -14, 0)` (Depth ~2,150 m, Twilight Ridge upper shelf, bright Extraction Buoy overhead).
- **5 Black Box Data Cores (exact world positions so WorldBuilder + MissionSystem agree!):**
  1. `Core #1 — Relay Pod`: `(22, -52, 85)` — Twilight Ridge overhang (Depth ~3,100 m)
  2. `Core #2 — Nereus-4 Bridge`: `(-34, -128, 155)` — Inside/beside the sunken research vessel `wreck_research_vessel.glb` positioned at `(-38, -134, 150)` (Depth ~5,000 m)
  3. `Core #3 — Archway Vault`: `(46, -186, 42)` — Beneath a grand basalt arch in Midnight Zone (Depth ~6,450 m)
  4. `Core #4 — Smoker Basin`: `(-28, -268, -75)` — Amid glowing Black Smoker hydrothermal chimneys (Depth ~8,500 m)
  5. `Core #5 — Hadal Heart`: `(12, -338, -165)` — Deepest tectonic fissure near the trench floor (Depth ~10,250 m, guarded by Leviathan patrol!)

---

## 5. Strict Module Ownership (6 Parallel Agents — ZERO Overlap!)
- **Orchestrator (shared):** `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `ARCHITECTURE_CONTRACT.md`, `src/contracts.ts`, `src/main.ts`, `README.md`.
- **K-Agent-1:** `blender/build_submersible.py`, `public/assets/models/kaiko9_sub.glb`, `blender/renders/sub_*.png`.
- **K-Agent-2:** `blender/build_fauna.py`, `public/assets/models/leviathan_angler.glb`, `jellyfish_giant.glb`, `abyss_fish.glb`, `blender/renders/leviathan_*.png`, `blender/renders/fauna_showcase.png`.
- **K-Agent-3:** `blender/build_environment.py`, `public/assets/models/wreck_research_vessel.glb`, `hydrothermal_vent.glb`, `blackbox_beacon.glb`, `rock_spire.glb`, `rock_arch.glb`, `blender/renders/wreck_*.png`, `blender/renders/vent_*.png`, `blender/renders/geology_*.png`.
- **K-Agent-4:** `src/graphics/*` (`UnderwaterEngine.ts`, `SonarShader.ts`, `AssetLoader.ts`), `src/world/*` (`TrenchField.ts`, `AbyssWorld.ts`, `MarineSnow.ts`).
- **K-Agent-5:** `src/physics/*` (`SubPhysics.ts`, `SubCameraRig.ts`), `src/entities/*` (`LeviathanAI.ts`, `FaunaManager.ts`, `MissionSystem.ts`).
- **K-Agent-6:** `scripts/generate_abyss_audio.py`, `public/assets/audio/*`, `src/audio/AbyssAudio.ts`, `src/input/SubInput.ts`, `src/ui/*` (`TerminalHud.ts`, `styles.css`, `SubConfigStore.ts`).
