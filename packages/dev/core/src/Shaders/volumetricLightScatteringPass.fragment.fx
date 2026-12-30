#if defined(ALPHATEST) || defined(NEED_UV)
varying vec2 vUV;
#endif

#if defined(ALPHATEST)
uniform sampler2D diffuseSampler;
uniform float alphaCutOff;
uniform float alphaTestFactor;
#endif


#define CUSTOM_FRAGMENT_DEFINITIONS

void main(void)
{
#if defined(ALPHATEST)
	vec4 diffuseColor = texture2D(diffuseSampler, vUV);

	if (diffuseColor.a * alphaTestFactor < alphaCutOff)
		discard;
#endif

	gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
}
