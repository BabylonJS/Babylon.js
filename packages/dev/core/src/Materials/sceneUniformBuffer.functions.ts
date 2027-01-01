import { type UniformBuffer } from "./uniformBuffer";

/**
 * Adds the uniforms of a scene UBO, in the order of the Scene block of the shaders (sceneUboDeclaration): the layouts must match.
 * With multiview, both eyes render in one draw: the UBO holds the view data of the left eye and of the right eye (the "R" uniforms), and
 * the position of each eye (vEyePositionL, vEyePositionR): vEyePosition keeps the camera's (the head's), for the shaders that read a
 * single position.
 * The temporal data of the view (previous view-projection, TAA jitter) is declared by the WGSL Scene struct only, after the GLSL block's
 * last member.
 * @param ubo the uniform buffer to add the uniforms to
 * @param multiview whether the UBO holds the view data of both eyes
 * @param webGPU whether the UBO is used by WGSL shaders (WebGPU)
 * @internal
 */
export function AddSceneUboUniforms(ubo: UniformBuffer, multiview: boolean, webGPU: boolean): void {
    ubo.addUniform("viewProjection", 16);
    if (multiview) {
        ubo.addUniform("viewProjectionR", 16);
    }
    ubo.addUniform("view", 16);
    ubo.addUniform("projection", 16);
    ubo.addUniform("vEyePosition", 4);
    ubo.addUniform("inverseProjection", 16);
    if (multiview) {
        ubo.addUniform("viewR", 16);
        ubo.addUniform("projectionR", 16);
        ubo.addUniform("inverseProjectionR", 16);
        ubo.addUniform("vEyePositionR", 4);
        ubo.addUniform("vEyePositionL", 4);
    }
    // the viewport in fragment coordinates: its origin and the inverse of its size (see Scene.finalizeSceneUbo)
    ubo.addUniform("viewportInfo", 4);
    if (webGPU) {
        ubo.addUniform("previousViewProjection", 16);
        ubo.addUniform("taaJitter", 2);
        if (multiview) {
            ubo.addUniform("previousViewProjectionR", 16);
        }
    }
}
