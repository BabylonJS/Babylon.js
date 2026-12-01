
### Core

- Honor projectionLayerInit.scaleFactor on WebGPU XR sessions - by [matthargett](https://github.com/matthargett) ([#19214](https://github.com/BabylonJS/Babylon.js/pull/19214))
- Preserve the camera output layer when finalizing post-processes - by [matthargett](https://github.com/matthargett) ([#19227](https://github.com/BabylonJS/Babylon.js/pull/19227))
- Set the SSAO2 camera when the SSAO pass is applied - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19237](https://github.com/BabylonJS/Babylon.js/pull/19237))
- Expose native command scopes for custom renderers - [_New Feature_] by [bghgary](https://github.com/bghgary) ([#19261](https://github.com/BabylonJS/Babylon.js/pull/19261))
- Use the material's alpha cutoff and the texture's UV set in the depth renderer and geometry buffer alpha test - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19245](https://github.com/BabylonJS/Babylon.js/pull/19245))
- Render materials, refraction backgrounds and cascaded shadows correctly in stereo - by [matthargett](https://github.com/matthargett) ([#19246](https://github.com/BabylonJS/Babylon.js/pull/19246))
- Upload decoded ImageData textures on WebGPU - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19243](https://github.com/BabylonJS/Babylon.js/pull/19243))
- Do not destroy the XR compositor's textures when a WebGPU XR render target is disposed - by [matthargett](https://github.com/matthargett) ([#19241](https://github.com/BabylonJS/Babylon.js/pull/19241))
- Apply the OpenPBR specular weight texture without a specular color texture - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19238](https://github.com/BabylonJS/Babylon.js/pull/19238))
- Release the storage RawTexture.clone() allocates and discards - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19236](https://github.com/BabylonJS/Babylon.js/pull/19236))
- Defer WebGPU external-video pipeline compilation - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19233](https://github.com/BabylonJS/Babylon.js/pull/19233))
- Update WebGPU XR depth attachment state when adopting a sub-image - by [matthargett](https://github.com/matthargett) ([#19215](https://github.com/BabylonJS/Babylon.js/pull/19215))
- Keep the level 0 size of uncompressed mipmapped KTX2 textures - by [SwastikTripathi](https://github.com/SwastikTripathi) ([#19230](https://github.com/BabylonJS/Babylon.js/pull/19230))
- Compose OpenPBR opacity sources - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19239](https://github.com/BabylonJS/Babylon.js/pull/19239))
- WebGPU: wait for the clear quad during initialization - [_Bug Fix_] by [Popov72](https://github.com/Popov72) ([#19249](https://github.com/BabylonJS/Babylon.js/pull/19249))
- Fix SceneLoader plugin factories with patched Promise constructors - [_Bug Fix_] by [Popov72](https://github.com/Popov72) ([#19248](https://github.com/BabylonJS/Babylon.js/pull/19248))
- Fix baked vertex animations in the geometry buffer - [_Bug Fix_] by [Popov72](https://github.com/Popov72) ([#19231](https://github.com/BabylonJS/Babylon.js/pull/19231))
- WebGPU: allow vertex data before the first submesh exists - by [matthargett](https://github.com/matthargett) ([#19240](https://github.com/BabylonJS/Babylon.js/pull/19240))
- WebXR: dispose pointer selection materials when an input source is removed - by [matthargett](https://github.com/matthargett) ([#19201](https://github.com/BabylonJS/Babylon.js/pull/19201))
- Make Curve3.ArcThru3Points full circles end once on the first point - by [SwastikTripathi](https://github.com/SwastikTripathi) ([#19228](https://github.com/BabylonJS/Babylon.js/pull/19228))
- WebGPU: invalidate stale render bundles - [_Bug Fix_] by [RaananW](https://github.com/RaananW) ([#19229](https://github.com/BabylonJS/Babylon.js/pull/19229))
- Fix manual resolveMSAATextures() on the bound render target (WebGL2) - by [samuelimbert](https://github.com/samuelimbert) ([#19222](https://github.com/BabylonJS/Babylon.js/pull/19222))
- WebGPU: issue the rendering group clears again in fast snapshot rendering - by [matthargett](https://github.com/matthargett) ([#19196](https://github.com/BabylonJS/Babylon.js/pull/19196))
- ClusteredLightContainer: skip disabled lights - by [vladosskins178](https://github.com/vladosskins178) ([#19218](https://github.com/BabylonJS/Babylon.js/pull/19218))
- WebGPU: ignore aborted query readbacks after a device loss - by [vladosskins178](https://github.com/vladosskins178) ([#19208](https://github.com/BabylonJS/Babylon.js/pull/19208))
- Turn PhotoDome/VideoDome faceForward to the camera's signed yaw - by [SwastikTripathi](https://github.com/SwastikTripathi) ([#19216](https://github.com/BabylonJS/Babylon.js/pull/19216))

### Inspector

- Add Animation Curve Editor support to Inspector Lite - by [ryantrem](https://github.com/ryantrem) ([#19203](https://github.com/BabylonJS/Babylon.js/pull/19203))

### Loaders

- Render materials, refraction backgrounds and cascaded shadows correctly in stereo - by [matthargett](https://github.com/matthargett) ([#19246](https://github.com/BabylonJS/Babylon.js/pull/19246))
- Apply the OpenPBR specular weight texture without a specular color texture - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19238](https://github.com/BabylonJS/Babylon.js/pull/19238))

### Materials

- Use the material's alpha cutoff and the texture's UV set in the depth renderer and geometry buffer alpha test - by [waywardmonkeys](https://github.com/waywardmonkeys) ([#19245](https://github.com/BabylonJS/Babylon.js/pull/19245))

### Playground

- Playground next: opt-in preview entry, contracts, and spec (W0) - by [RaananW](https://github.com/RaananW) ([#19255](https://github.com/BabylonJS/Babylon.js/pull/19255))
