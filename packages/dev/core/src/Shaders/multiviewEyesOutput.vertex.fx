// Draws both eyes at once (multiview): each view reads the layer of its eye
attribute vec2 position;

varying vec2 vUV;
flat varying float vEyeLayer;

const vec2 madd = vec2(0.5, 0.5);

void main(void) {
    vEyeLayer = float(gl_ViewID_OVR);
    vUV = position * madd + madd;
    gl_Position = vec4(position, 0.0, 1.0);
}
