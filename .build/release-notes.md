
### Addons

- Fix typos in comments - by [JayPokale](https://github.com/JayPokale) ([#19339](https://github.com/BabylonJS/Babylon.js/pull/19339))

### Core

- NodeMaterial: convert a vec4 to linear space in WGSL - by [enriqxxx](https://github.com/enriqxxx) ([#19347](https://github.com/BabylonJS/Babylon.js/pull/19347))
- Fix WebGPU GPU picking render-target coordinates - [_Bug Fix_] by [Popov72](https://github.com/Popov72) ([#19341](https://github.com/BabylonJS/Babylon.js/pull/19341))
- Fix black screenshots when switching away from a camera with SSAO2 - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19235](https://github.com/BabylonJS/Babylon.js/pull/19235))
- Fix typos in comments - by [JayPokale](https://github.com/JayPokale) ([#19339](https://github.com/BabylonJS/Babylon.js/pull/19339))
- EffectWrapper.updateEffect: release the effect it replaces, so it leaves the compiled effects cache - by [vladosskins178](https://github.com/vladosskins178) ([#19324](https://github.com/BabylonJS/Babylon.js/pull/19324))
- Floating origin: keep the offset matrix update flag while its inputs are unchanged - by [vladosskins178](https://github.com/vladosskins178) ([#19316](https://github.com/BabylonJS/Babylon.js/pull/19316))
- Use the current camera for opaque and alpha-test distance sorts - by [matthargett](https://github.com/matthargett) ([#19291](https://github.com/BabylonJS/Babylon.js/pull/19291))
- Honor projectionLayerInit.textureUsage in WebGPU XR sessions - by [matthargett](https://github.com/matthargett) ([#19296](https://github.com/BabylonJS/Babylon.js/pull/19296))
- Apply shadow maps to OpenPBRMaterial - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19242](https://github.com/BabylonJS/Babylon.js/pull/19242))
- Issue the clear of a camera's target lazily, after the render targets rendered first - by [matthargett](https://github.com/matthargett) ([#19297](https://github.com/BabylonJS/Babylon.js/pull/19297))
- Reuse unchanged single-buffer groups when WebGPU mesh bindings change - by [matthargett](https://github.com/matthargett) ([#19298](https://github.com/BabylonJS/Babylon.js/pull/19298))
- AbstractMesh: Lazily allocate mesh GPU uniform buffer on first use - by [matthargett](https://github.com/matthargett) ([#19332](https://github.com/BabylonJS/Babylon.js/pull/19332))
- WebGPU: avoid a staging submission per small aligned texture upload - by [matthargett](https://github.com/matthargett) ([#19277](https://github.com/BabylonJS/Babylon.js/pull/19277))
- UniformBuffer: stage integer uniforms as 32-bit words, so ints that are -0 or NaN as floats reach the GPU unchanged - by [vladosskins178](https://github.com/vladosskins178) ([#19321](https://github.com/BabylonJS/Babylon.js/pull/19321))
- Avoid duplicate vertices at the end of a Path3D slice - by [aslanmuradov](https://github.com/aslanmuradov) ([#19313](https://github.com/BabylonJS/Babylon.js/pull/19313))
- Alpha test OpenPBR in the shadow and depth passes - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19268](https://github.com/BabylonJS/Babylon.js/pull/19268))
- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- Reuse WebGPU compute bind groups when dispatch bindings alternate - by [matthargett](https://github.com/matthargett) ([#19276](https://github.com/BabylonJS/Babylon.js/pull/19276))
- Skip meshes without submeshes when invalidating WebGPU vertex buffers - by [vladosskins178](https://github.com/vladosskins178) ([#19189](https://github.com/BabylonJS/Babylon.js/pull/19189))
- Keep the depth of a WebXR multiview target when it is bound again - by [matthargett](https://github.com/matthargett) ([#19247](https://github.com/BabylonJS/Babylon.js/pull/19247))
- Exclude the hardware depth texture from geometry shader color outputs - by [matthargett](https://github.com/matthargett) ([#19282](https://github.com/BabylonJS/Babylon.js/pull/19282))
- Start the WebGPU frame timer at the frame boundary - by [matthargett](https://github.com/matthargett) ([#19279](https://github.com/BabylonJS/Babylon.js/pull/19279))
- Keep a packed OpenPBR specular weight when the specular color texture changes - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19264](https://github.com/BabylonJS/Babylon.js/pull/19264))
- Read WebXR pose attributes once per camera update - by [matthargett](https://github.com/matthargett) ([#19308](https://github.com/BabylonJS/Babylon.js/pull/19308))
- Prepare an effect's shaders again when a define fallback applies - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19253](https://github.com/BabylonJS/Babylon.js/pull/19253))
- Add SOG v3 Gaussian splat support - by [CedricGuillemet](https://github.com/CedricGuillemet) ([#19270](https://github.com/BabylonJS/Babylon.js/pull/19270))
- Keep BezierCurve.Interpolate finite where the curve's x slope is 0 - by [SwastikTripathi](https://github.com/SwastikTripathi) ([#19178](https://github.com/BabylonJS/Babylon.js/pull/19178))
- Pack WebGPU texture rows into the supplied readback buffer - by [yucheng-du](https://github.com/yucheng-du) ([#19302](https://github.com/BabylonJS/Babylon.js/pull/19302))
- SSAO2: rebuild the SSAO effect when the camera mode differs from the one it was built for - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19272](https://github.com/BabylonJS/Babylon.js/pull/19272))
- Filter effect-layer meshes before preparing instance batches - by [matthargett](https://github.com/matthargett) ([#19293](https://github.com/BabylonJS/Babylon.js/pull/19293))
- WebXR: release the render targets and GPU objects each WebGL session leaves behind - by [matthargett](https://github.com/matthargett) ([#19202](https://github.com/BabylonJS/Babylon.js/pull/19202))
- Size the first camera post-process from its output target - by [matthargett](https://github.com/matthargett) ([#19269](https://github.com/BabylonJS/Babylon.js/pull/19269))
- Restore the WebGPU scissor rectangle after disabling it - by [matthargett](https://github.com/matthargett) ([#19273](https://github.com/BabylonJS/Babylon.js/pull/19273))
- Avoid creating an empty utility scene during XR pointer picking - by [matthargett](https://github.com/matthargett) ([#19275](https://github.com/BabylonJS/Babylon.js/pull/19275))
- Avoid depth allocations for glow and highlight blur targets - by [matthargett](https://github.com/matthargett) ([#19281](https://github.com/BabylonJS/Babylon.js/pull/19281))
- Orient double-sided shadow normal bias toward the light - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19128](https://github.com/BabylonJS/Babylon.js/pull/19128))

### GUI

- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Inspector

- Give the Inspector bridge tests generous session timeouts - by [RaananW](https://github.com/RaananW) ([#19310](https://github.com/BabylonJS/Babylon.js/pull/19310))
- Orient double-sided shadow normal bias toward the light - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19128](https://github.com/BabylonJS/Babylon.js/pull/19128))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Loaders

- glTF transmission: keep the scene not ready until new meshes are classified - [_Bug Fix_] by [bkaradzic-microsoft](https://github.com/bkaradzic-microsoft) ([#19307](https://github.com/BabylonJS/Babylon.js/pull/19307))
- Keep a packed OpenPBR specular weight when the specular color texture changes - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19264](https://github.com/BabylonJS/Babylon.js/pull/19264))
- Add SOG v3 Gaussian splat support - by [CedricGuillemet](https://github.com/CedricGuillemet) ([#19270](https://github.com/BabylonJS/Babylon.js/pull/19270))

### Node Editor

- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Node Geometry Editor

- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Node Particle Editor

- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Node Render Graph Editor

- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Playground

- Playground: run classic and ESM scenes in the next preview - [_New Feature_] by [RaananW](https://github.com/RaananW) ([#19326](https://github.com/BabylonJS/Babylon.js/pull/19326))
- Playground: Emit TS via lightweight compiler worker instead of blocking on Monaco TS worker - by [matthargett](https://github.com/matthargett) ([#19328](https://github.com/BabylonJS/Babylon.js/pull/19328))
- Playground next: add the host run service - by [RaananW](https://github.com/RaananW) ([#19312](https://github.com/BabylonJS/Babylon.js/pull/19312))
- Add the Playground Next toolbar and runtime status - [_New Feature_] by [RaananW](https://github.com/RaananW) ([#19317](https://github.com/BabylonJS/Babylon.js/pull/19317))
- Playground next: add Monaco editor service - by [RaananW](https://github.com/RaananW) ([#19284](https://github.com/BabylonJS/Babylon.js/pull/19284))
- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- Playground next: recognize Lite snippets and expand the compatibility corpus - [_New Feature_] by [RaananW](https://github.com/RaananW) ([#19311](https://github.com/BabylonJS/Babylon.js/pull/19311))
- Playground next: add the Fluent peer-pane workspace - by [RaananW](https://github.com/RaananW) ([#19289](https://github.com/BabylonJS/Babylon.js/pull/19289))
- Playground next: add V3 document codec - [_New Feature_] by [RaananW](https://github.com/RaananW) ([#19285](https://github.com/BabylonJS/Babylon.js/pull/19285))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))
- Playground next: compile and pin ESM imports - [_New Feature_] by [RaananW](https://github.com/RaananW) ([#19287](https://github.com/BabylonJS/Babylon.js/pull/19287))
- Playground next: add the authenticated runner bridge - [_New Feature_] by [RaananW](https://github.com/RaananW) ([#19288](https://github.com/BabylonJS/Babylon.js/pull/19288))

### Sandbox

- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Serializers

- Fix(glTFExporter): preserve remapped buffer views and offsets for float joint indices - by [ShakilUrRehman21](https://github.com/ShakilUrRehman21) ([#19335](https://github.com/BabylonJS/Babylon.js/pull/19335))

### Smart Filters

- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))

### Viewer

- Use DOM text APIs across editors and tools, and add a lint rule - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19267](https://github.com/BabylonJS/Babylon.js/pull/19267))
- Playground next: add the Fluent peer-pane workspace - by [RaananW](https://github.com/RaananW) ([#19289](https://github.com/BabylonJS/Babylon.js/pull/19289))
- chore(deps): update compatible dependencies and reduce audit findings - by [RaananW](https://github.com/RaananW) ([#19295](https://github.com/BabylonJS/Babylon.js/pull/19295))
