import * as THREE from 'three';
import type { SonarPulseState } from '../contracts';

/** One pulse is shared by all compiled material variants, including instanced rocks. */
export const sonarUniforms = {
  uSonarOrigin: { value: new THREE.Vector3() },
  uSonarRadius: { value: 0 },
  uSonarMaxRadius: { value: 0 },
  uSonarIntensity: { value: 0 },
  uTime: { value: 0 },
  uShimmer: { value: 0 },
};

export function updateSonarUniforms(pulse: SonarPulseState, time: number): void {
  const u = sonarUniforms;
  u.uTime.value = time;
  u.uSonarOrigin.value.copy(pulse.origin);
  u.uSonarRadius.value = Math.max(0, pulse.radius);
  u.uSonarMaxRadius.value = Math.max(0, pulse.maxRadius);
  u.uSonarIntensity.value = pulse.active && pulse.maxRadius > 0
    ? THREE.MathUtils.clamp(pulse.intensity, 0, 1) : 0;
}

type Surface = THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
const patches = new WeakMap<Surface, { artifact: boolean }>();

const sonarFragment = /* glsl */ `
  varying vec3 vEchoWorld;
  uniform vec3 uSonarOrigin;
  uniform float uSonarRadius, uSonarMaxRadius, uSonarIntensity, uTime, uShimmer;

  // Filter in pixels, so even the fine two-metre isolines survive a grazing view.
  float echoLine(float coord, float footprint, float width) {
    float d = abs(fract(coord + 0.5) - 0.5);
    float aa = max(0.0003, footprint);
    return (1.0 - smoothstep(width, width + aa, d))
      * (1.0 - smoothstep(0.28, 0.88, aa));
  }

  vec3 echoReturn(vec3 p) {
    float d = length(p - uSonarOrigin);
    float behind = uSonarRadius - d;
    float footprint = min(1.9, fwidth(d));
    vec3 lineCoords = p * vec3(0.125, 0.5, 0.125);
    vec3 filterWidth = fwidth(lineCoords);
    float range = 1.0 - smoothstep(uSonarMaxRadius - 0.7, uSonarMaxRadius + 0.01, d);
    float edge = 0.30 + d * 0.0014;
    float shell = 1.0 - smoothstep(edge, edge + 0.24 + footprint, abs(behind));
    float inside = smoothstep(-0.06, 0.4, behind);
    float tail = max(0.0, behind);
    float wake = inside * exp2(-tail * 0.048) * (1.0 - smoothstep(43.0, 74.0, tail));
    float crest = exp2(-abs(behind) * (behind > 0.0 ? 0.39 : 1.95));
    float isoline = echoLine(lineCoords.y, filterWidth.y, 0.018);
    float grid = max(echoLine(lineCoords.x, filterWidth.x, 0.004),
                     echoLine(lineCoords.z, filterWidth.z, 0.004));
    float ripple = 0.5 + 0.5 * cos(1.9 * behind - uTime * 0.65);
    vec3 light = vec3(0.028, 2.6, 3.65) * shell
               + vec3(0.0, 0.45, 0.81) * crest
               + vec3(0.005, 0.62, 0.76) * wake *
                 (0.047 + 0.72 * isoline + 0.32 * grid + 0.10 * ripple * crest);
    #ifdef ECHO_ARTIFACT
      float memory = inside * (1.0 - smoothstep(25.0, 106.0, tail));
      light = vec3(1.0, 0.37, 0.022) *
        (shell * 12.0 + crest * 4.0 + memory * (5.7 + 1.4 * sin(uTime * 11.0)));
    #endif
    return light * (range * sqrt(uSonarIntensity));
  }
`;

export function patchMaterialWithSonar(
  material: Surface,
  options: { isArtifact?: boolean } = {},
): void {
  const artifact = options.isArtifact === true;
  const existing = patches.get(material);
  if (existing) {
    if (existing.artifact !== artifact) {
      existing.artifact = artifact;
      material.needsUpdate = true;
    }
    return;
  }

  const variant = { artifact };
  patches.set(material, variant);
  const original = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey();
  material.customProgramCacheKey = () => `${baseKey}|kaiko-echo-v3:${Number(variant.artifact)}`;
  material.onBeforeCompile = function (shader, renderer) {
    original.call(this, shader, renderer);
    Object.assign(shader.uniforms, sonarUniforms);
    shader.vertexShader = 'varying vec3 vEchoWorld;\n' + shader.vertexShader.replace(
      '#include <project_vertex>',
      /* glsl */ `
        #include <project_vertex>
        // Same deformation, batching and instance transform as the projected vertex.
        // worldpos_vertex itself is conditional on envmaps, lights and shadows.
        vec4 echoPosition = vec4(transformed, 1.0);
        #ifdef USE_BATCHING
          echoPosition = batchingMatrix * echoPosition;
        #endif
        #ifdef USE_INSTANCING
          echoPosition = instanceMatrix * echoPosition;
        #endif
        vEchoWorld = (modelMatrix * echoPosition).xyz;
      `,
    );
    shader.fragmentShader = (variant.artifact ? '#define ECHO_ARTIFACT\n' : '') +
      sonarFragment + shader.fragmentShader
        .replace('#include <opaque_fragment>', /* glsl */ `
          if (uShimmer > 0.001 && vEchoWorld.y > -110.0) {
            vec2 q = vEchoWorld.xz * 0.49 + vEchoWorld.y * vec2(0.23, -0.16);
            float bend = sin(q.x * 0.79 + uTime * 0.48) + cos(q.y * 0.67 - uTime * 0.37);
            float lace = sin(q.y * 1.3 + bend) + cos(q.x - bend * 1.25 + uTime * 0.41);
            float caustic = exp2(-abs(lace) * 7.5);
            outgoingLight += diffuseColor.rgb * vec3(0.075, 0.35, 0.48)
              * (uShimmer * caustic * smoothstep(-110.0, -8.0, vEchoWorld.y));
          }
          #include <opaque_fragment>
        `)
        .replace('#include <fog_fragment>', /* glsl */ `
          #include <fog_fragment>
          // Sound returns are independent of optical extinction. HDR passes receive
          // linear radiance. The direct (low) path already converted the base colour.
          if (uSonarIntensity > 0.0001) {
            vec3 echo = echoReturn(vEchoWorld);
            #ifdef TONE_MAPPING
              echo = toneMapping(echo);
            #endif
            gl_FragColor.rgb += linearToOutputTexel(vec4(echo, 1.0)).rgb;
          }
        `);
  };
  material.needsUpdate = true;
}
