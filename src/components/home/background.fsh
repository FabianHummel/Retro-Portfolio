#version 300 es
precision highp float;

uniform sampler2D u_tex0; // Current Background
uniform sampler2D u_tex1; // Current Subject
uniform sampler2D u_tex2; // Next Background
uniform sampler2D u_tex3; // Next Subject

// Replace `uniform float u_fade;` with:
uniform float u_transitionTime; // Seconds elapsed since transition began (0.0 when idle)
uniform float u_tileSize; // Target tile size in physical pixels (100.0 * dpr)
uniform vec2 u_resolution; // Canvas pixel size
uniform vec2 u_uvScale; // Added: scales screen UV delta into image UV delta

in vec2 v_screenUV;
in vec2 v_bgUV;
in vec2 v_subjUV;

out vec4 fragColor;

const float PI = 3.14159265359;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float easeMechanical(float t) {
    t = clamp(t, 0.0, 1.0);
    float c1 = 1.70158;
    float c3 = c1 + 1.0;
    float x = t - 1.0;
    return 1.0 + c3 * pow(x, 3.0) + c1 * pow(x, 2.0);
}

vec4 sampleLayer(sampler2D tex, vec2 uv) {
    vec2 bounds = step(0.0, uv) * step(uv, vec2(1.0));
    float mask = bounds.x * bounds.y;
    return texture(tex, uv) * mask;
}

vec4 compositeOver(vec4 fg, vec4 bg) {
    // Premultiplied Source-Over: out = fg + bg * (1 - fg.a)
    return fg + bg * (1.0 - fg.a);
}

vec4 sampleCurrent(vec2 deltaUV) {
    return compositeOver(
        sampleLayer(u_tex1, v_subjUV + deltaUV),
        sampleLayer(u_tex0, v_bgUV + deltaUV)
    );
}

vec4 sampleNext(vec2 deltaUV) {
    return compositeOver(
        sampleLayer(u_tex3, v_subjUV + deltaUV),
        sampleLayer(u_tex2, v_bgUV + deltaUV)
    );
}

void main() {
    // 1. Dynamic grid based on physical tile size
    vec2 grid = max(vec2(1.0), round(u_resolution / u_tileSize));
    vec2 cellId = floor(v_screenUV * grid);
    vec2 cellUV = fract(v_screenUV * grid) - 0.5;

    // 2. Constant physical speed wave (in CSS-equivalent pixels/sec) + fixed tile flip duration
    float flipDuration = 1.0; // Every tile takes 0.45s to flip on both mobile & desktop
    float waveSpeed = 500.0; // Wave sweeps at 900px per second across the screen

    // Distance of this tile's center from top-left in normalized tile-pixel units
    vec2 tilePosPx = (cellId + 0.5) * (u_resolution / grid);
    // Normalize by u_tileSize / 100.0 (= dpr) so speed is identical in CSS pixels/sec
    float dprScale = u_tileSize / 100.0;
    float distCssPx = (tilePosPx.x + tilePosPx.y) * 0.7071 / max(dprScale, 0.001);

    float jitter = (hash21(cellId) - 0.5) * 0.22; // ±0.22s subtle mechanical variance
    float delay = max(0.0, (distCssPx / waveSpeed) + jitter);

    // Fast path before transition starts
    if (u_transitionTime <= 0.0001) {
        fragColor = sampleCurrent(vec2(0.0));
        return;
    }

    float localT = clamp((u_transitionTime - delay) / flipDuration, 0.0, 1.0);

    // Fast path once all tiles have finished flipping
    float maxDistCssPx = (u_resolution.x + u_resolution.y) * 0.7071 / max(dprScale, 0.001);
    float totalDuration = (maxDistCssPx / waveSpeed) + 0.08 + flipDuration;
    if (u_transitionTime >= totalDuration) {
        fragColor = sampleNext(vec2(0.0));
        return;
    }

    float easedT = easeMechanical(localT);

    // 3. 3D Ray-Plane Intersection
    float angle = easedT * PI;
    float c = cos(angle);
    float s = sin(angle);

    float camDist = 2.6;
    vec3 rayOrigin = vec3(0.0, 0.0, -camDist);
    vec3 rayDir = normalize(vec3(cellUV, camDist));

    vec3 normal = vec3(s, 0.0, -c);
    float denom = dot(rayDir, normal);

    vec3 recessColor = vec3(0.045, 0.05, 0.058);

    if (abs(denom) < 0.001) {
        fragColor = vec4(recessColor, 1.0);
        return;
    }

    float tHit = dot(-rayOrigin, normal) / denom;
    vec3 hitPos = rayOrigin + rayDir * tHit;

    // FIXED: '+' instead of '-' so Z projects onto the rotated plane's tangent axis
    vec2 planeUV = vec2(hitPos.x * c + hitPos.z * s, hitPos.y);

    float activeMask = sin(clamp(localT, 0.0, 1.0) * PI);
    float halfSize = mix(0.5, 0.482, activeMask);

    if (abs(planeUV.x) > halfSize || abs(planeUV.y) > halfSize) {
        fragColor = vec4(recessColor, 1.0);
        return;
    }

    bool isBackFace = c < 0.0;
    vec2 localSampleUV = isBackFace ? vec2(-planeUV.x, planeUV.y) : planeUV;

    // FIXED: Multiply screen-space UV shift by u_uvScale so texture stays locked to tile
    vec2 uvShift = ((localSampleUV - cellUV) / grid) * u_uvScale;

    vec4 texColor = isBackFace ? sampleNext(uvShift) : sampleCurrent(uvShift);

    float shade = mix(0.45, 1.0, abs(c));
    fragColor = vec4(texColor.rgb * shade, texColor.a);
}
