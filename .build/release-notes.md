
### Addons

- chore(deps): update age-eligible dependencies - by [RaananW](https://github.com/RaananW) ([#19387](https://github.com/BabylonJS/Babylon.js/pull/19387))

### Core

- Register BaseTexture.sphericalPolynomial for Native and DDS cube textures - [_Bug Fix_] by [RaananW](https://github.com/RaananW) ([#19366](https://github.com/BabylonJS/Babylon.js/pull/19366))
- Encode linear PBR reflectance textures as sRGB in the glTF exporter - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19266](https://github.com/BabylonJS/Babylon.js/pull/19266))
- Gaussian Splatting: wait for a render target camera's first sort after the first render - by [marns](https://github.com/marns) ([#19337](https://github.com/BabylonJS/Babylon.js/pull/19337))
- XR layers: destroy a removed layer once the render state without it is in effect - by [matthargett](https://github.com/matthargett) ([#19244](https://github.com/BabylonJS/Babylon.js/pull/19244))
- Meshes/Scene: keep Mesh & InstancedMesh hidden classes stable across optional features and cloning - by [matthargett](https://github.com/matthargett) ([#19343](https://github.com/BabylonJS/Babylon.js/pull/19343))
- WebGPU: report WGSL compilation errors of render effects through onError - by [Popov72](https://github.com/Popov72) ([#19345](https://github.com/BabylonJS/Babylon.js/pull/19345))
- Add opt-in lazy pointer-up picking after drags - [_New Feature_] by [Popov72](https://github.com/Popov72) ([#19309](https://github.com/BabylonJS/Babylon.js/pull/19309))
- Add opt-in lazy pointer-up picking after drags - by [Popov72](https://github.com/Popov72) ([#19356](https://github.com/BabylonJS/Babylon.js/pull/19356))
- Fix SphericalPolynomial.scaleInPlace and addAmbient not reaching the shader (stale cached harmonics) - by [Bboissen](https://github.com/Bboissen) ([#19048](https://github.com/BabylonJS/Babylon.js/pull/19048))
- Add opt-in lazy pointer-up picking after drags - [_New Feature_] by [Popov72](https://github.com/Popov72) ([#19309](https://github.com/BabylonJS/Babylon.js/pull/19309))
- Build the material UBO layout before binding it for a non-standalone ShadowDepthWrapper - by [samuelimbert](https://github.com/samuelimbert) ([#19280](https://github.com/BabylonJS/Babylon.js/pull/19280))
- Fix Path2 curves repeating their start point - by [SwastikTripathi](https://github.com/SwastikTripathi) ([#19352](https://github.com/BabylonJS/Babylon.js/pull/19352))
- Honor reported WebXR session feature grants on native runtimes - by [matthargett](https://github.com/matthargett) ([#19274](https://github.com/BabylonJS/Babylon.js/pull/19274))
- Export OpenPBR specular weight maps in KHR_materials_specular - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19265](https://github.com/BabylonJS/Babylon.js/pull/19265))
- Effect: report a shader file that fails to load through the effect's error path - by [vladosskins178](https://github.com/vladosskins178) ([#19329](https://github.com/BabylonJS/Babylon.js/pull/19329))
- Find the texture loader when the URL's query string has a dot - by [farisbasha](https://github.com/farisbasha) ([#19340](https://github.com/BabylonJS/Babylon.js/pull/19340))
- Havok: notify collision ended observers only when a collision ends and drop them with their body - by [Arthur031221](https://github.com/Arthur031221) ([#19331](https://github.com/BabylonJS/Babylon.js/pull/19331))

### Inspector

- chore(deps): update age-eligible dependencies - by [RaananW](https://github.com/RaananW) ([#19387](https://github.com/BabylonJS/Babylon.js/pull/19387))
- Playground & Inspector v2: fix full/frame blank-screen crash and add responsive mobile layout - by [matthargett](https://github.com/matthargett) ([#19334](https://github.com/BabylonJS/Babylon.js/pull/19334))

### Loaders

- Encode linear PBR reflectance textures as sRGB in the glTF exporter - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19266](https://github.com/BabylonJS/Babylon.js/pull/19266))
- Export OpenPBR specular weight maps in KHR_materials_specular - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19265](https://github.com/BabylonJS/Babylon.js/pull/19265))

### Materials

- Build the material UBO layout before binding it for a non-standalone ShadowDepthWrapper - by [samuelimbert](https://github.com/samuelimbert) ([#19280](https://github.com/BabylonJS/Babylon.js/pull/19280))

### Playground

- chore(deps): update age-eligible dependencies - by [RaananW](https://github.com/RaananW) ([#19387](https://github.com/BabylonJS/Babylon.js/pull/19387))
- Package the Playground runner on a dedicated origin - by [RaananW](https://github.com/RaananW) ([#19365](https://github.com/BabylonJS/Babylon.js/pull/19365))
- Playground next: add document sharing and Babylon IntelliSense - by [RaananW](https://github.com/RaananW) ([#19325](https://github.com/BabylonJS/Babylon.js/pull/19325))
- Playground V3 readers - by [RaananW](https://github.com/RaananW) ([#19364](https://github.com/BabylonJS/Babylon.js/pull/19364))
- Playground: honor ?norun and Auto-run opt-out in Editor V2 - [_Bug Fix_] by [alexchuber](https://github.com/alexchuber) ([#19351](https://github.com/BabylonJS/Babylon.js/pull/19351))
- Playground & Inspector v2: fix full/frame blank-screen crash and add responsive mobile layout - by [matthargett](https://github.com/matthargett) ([#19334](https://github.com/BabylonJS/Babylon.js/pull/19334))

### Sandbox

- Playground & Inspector v2: fix full/frame blank-screen crash and add responsive mobile layout - by [matthargett](https://github.com/matthargett) ([#19334](https://github.com/BabylonJS/Babylon.js/pull/19334))

### Serializers

- Encode linear PBR reflectance textures as sRGB in the glTF exporter - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19266](https://github.com/BabylonJS/Babylon.js/pull/19266))
- Fix(STL): use mesh.name for endsolid when exporting individual meshes - by [ShakilUrRehman21](https://github.com/ShakilUrRehman21) ([#19336](https://github.com/BabylonJS/Babylon.js/pull/19336))
- Export OpenPBR specular weight maps in KHR_materials_specular - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19265](https://github.com/BabylonJS/Babylon.js/pull/19265))

### Viewer

- chore(deps): update age-eligible dependencies - by [RaananW](https://github.com/RaananW) ([#19387](https://github.com/BabylonJS/Babylon.js/pull/19387))
