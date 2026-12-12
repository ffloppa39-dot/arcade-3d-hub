# ORBITAL SIGNAL // 1989 — Architecture & 3D Asset Contract

**Project root:** `/Users/bo/.t3/scratch/2026-12-12-73f335ff/orbital-signal-1989`
(NEVER touch parent AUTOBAHN APEX or `kaiko-9-hadal-descent/`!)

## 1. Vision & Style
A dark, atmospheric, cinematic **1989 Cassette-Futurist Zero-G 3D Space Expedition** set in the icy rings of Saturn:
- **Aesthetic:** *Alien (1979)* + *2001* + late-80s Soviet/ESA orbital hardware — brushed thermal foil (gold MLI Kapton), riveted white ceramic hull tiles, dark titanium docking collars, amber-phosphor CRT vector instruments, optional subtle VHS/CRT scanline + film grain + chromatic aberration toggle, dramatic high-contrast sunlit Saturn and sweeping icy ring shadows!
- **Core Gameplay:** Pilot the 6-DOF orbital utility tug **VOSKHOD-89** through a spinning debris field of the silent orbital relay station *ZARYA-7*. Track radio-frequency bearings on your CRT vector scope, intercept & lock onto **6 drifting Black-Signal Telemetry Capsules** with your magnetic capture/tractor beam (holding steady within 18 m for 2.5 s while matching drift!), dodge rotating solar-array wreckage & ring ice boulders, and dock at the central **ZARYA-7 Core Relay Ring** to transmit the decoded signal!
- **Cameras:** `cockpit` (1st-person analog CRT cabin with tilting dual flight sticks `Stick_L` / `Stick_R` & live amber vector oscilloscope!), `chase`, `close`, `orbit`.

## 2. Blender 3D Asset Contract (export_yup=True, Forward = +Z in glTF = -Y in Blender)
Blender 4.5.9 LTS: `/Users/bo/Applications/Blender.app/Contents/MacOS/Blender --background --python ...`
Always Draco-compress (`export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6`), verify zero stray Blender processes after export/render!

1. **`public/assets/models/voskhod89_tug.glb`** (~35k–60k tris, < 2.5 MB, ~5.6m L × 4.2m W × 2.8m H):
   - Authentic 1989 orbital tug (ZERO boxes!): faceted/curved armored cockpit module with recessed thick quartz viewports (`Glass_Viewport`, `FrontSide` so 1st-person interior view is crystal clear!), gold Kapton MLI foil thermal blankets, cylindrical propellant tanks with red/white striping, 4 quad-nozzle RCS thruster clusters (`RCS_FL/FR/RL/RR`), twin main rear bell nozzles (`Engine_L/R` with `Mat_EngineGlow`), front folding solar/radar antennas, front magnetic docking ring (`DockRing`), and **detailed 1st-person analog CRT Cockpit** (`CockpitInterior`, `Stick_L`, `Stick_R`, glowing amber-green CRT screen material `Mat_CRT_Screen` for live vector oscilloscope!).
   - Required renders: `tug_front34.png`, `tug_rear34.png`, `tug_cockpit.png` (report exact glTF `cockpitEye` `(x, y, z)`, pitch, and `Mat_CRT_Screen` UV bounds!).
2. **`public/assets/models/station_ring.glb`** (~18k–32k tris, < 1.8 MB, ~44m diameter):
   - Iconic rotating-style derelict orbital relay station **ZARYA-7**: central illuminated docking ring bay with pulsing green/amber approach guide lights (`Mat_DockBeacon`), spoked truss arms, pressurized cylindrical habitat modules with gold foil & portholes, huge dish antenna!
3. **`public/assets/models/signal_capsule.glb`** (~4k–9k tris, < 350 KB, ~2.2m tall):
   - Retro-orbital data capsule (inspired by Corona/Vostok return spheres): spherical titanium heat-shielded pod with gold foil collar, fold-out dipole radio antennas, and bright pulsing amber-cyan transmitter dome (`Mat_CapsuleBeacon`).
4. **`public/assets/models/solar_debris.glb`** (< 3,500 tris, ~11m wide): bent broken orbital solar wing truss with deep-blue photovoltaic cells & torn foil.
5. **`public/assets/models/ice_rock.glb`** (< 2,000 tris, ~6m): sculpted crystalline Saturn-ring ice/silicate boulder for 400+ `InstancedMesh` scattering.
- Render: `space_assets_showcase.png` (station + capsule + solar debris + ice rock).
