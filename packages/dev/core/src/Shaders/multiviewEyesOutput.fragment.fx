precision highp sampler2DArray;

varying vec2 vUV;
flat varying float vEyeLayer;

// the view of each eye, in a layer
uniform sampler2DArray eyesSampler;

void main(void) {
    gl_FragColor = texture(eyesSampler, vec3(vUV, vEyeLayer));
}
