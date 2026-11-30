#version 300 es

layout(location = 0) in vec2 a_position;

uniform vec2 u_uvScale;
uniform vec2 u_bgUVOffset;
uniform vec2 u_subjUVOffset;

out vec2 v_screenUV;
out vec2 v_bgUV;
out vec2 v_subjUV;

void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);

    vec2 cssUV = vec2(a_position.x * 0.5 + 0.5, 0.5 - a_position.y * 0.5);
    v_screenUV = cssUV;
    v_bgUV = cssUV * u_uvScale + u_bgUVOffset;
    v_subjUV = cssUV * u_uvScale + u_subjUVOffset;
}
