attribute position: vec3f;
flat varying vOffset: u32;
flat varying vMask: u32;

// Uniforms
#include<sceneUboDeclaration>

var lightDataTexture: texture_2d<f32>;
uniform tileMaskResolution: vec3f;
// (eyes, batches per eye): with a camera rendering both eyes at once (multiview), each light has an instance per eye
uniform tileMaskEyes: vec2f;
// the view of the second eye from the view space of the first eye (the view of the pass), and its projection
uniform secondEyeView: mat4x4f;
uniform secondEyeProjection: mat4x4f;
uniform halfTileRes: vec2f;

#include<clusteredLightingFunctions>

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    let eyes = u32(uniforms.tileMaskEyes.x);
    let lightIndex = vertexInputs.instanceIndex / eyes;
    let eye = vertexInputs.instanceIndex - lightIndex * eyes;
    let light = getClusteredLight(lightDataTexture, lightIndex);
    let range = light.vLightFalloff.x;

    // Disabled lights have a negative range: collapse the proxy so it does not add the light to any tile
    if (range < 0.0) {
        vertexOutputs.position = vec4f(0, 0, 0, 1);
        vertexOutputs.vMask = 0u;
        return vertexOutputs;
    }

    var viewPosition = scene.view * vec4f(light.vLightData.xyz, 1);
    var eyeProjection = scene.projection;
    if (eye > 0u) {
        viewPosition = uniforms.secondEyeView * viewPosition;
        eyeProjection = uniforms.secondEyeProjection;
    }
    let viewPositionSq = viewPosition * viewPosition;

    // Squared distance for both XZ and YZ
    let distSq = viewPositionSq.xy + viewPositionSq.z;
    // Compute the horizontal and vertical angles to rotate by to get the sphere horizon positions
    let sinSq = (range * range) / distSq;
    // Rotation is multiplied by cos (cos^2 and sin*cos) to scale down the vector after rotation
    let cosSq = max(1.0 - sinSq, vec2f(0.01));
    // Flip the sin values (reversing rotation) if the position is negative
    let sinCos = vertexInputs.position.xy * sqrt(sinSq * cosSq);

    // Apply rotation
#ifdef RIGHT_HANDED
    let rotatedX = mat2x2f(cosSq.x, sinCos.x, -sinCos.x, cosSq.x) * viewPosition.xz;
    let rotatedY = mat2x2f(cosSq.y, sinCos.y, -sinCos.y, cosSq.y) * viewPosition.yz;
#else
    let rotatedX = mat2x2f(cosSq.x, -sinCos.x, sinCos.x, cosSq.x) * viewPosition.xz;
    let rotatedY = mat2x2f(cosSq.y, -sinCos.y, sinCos.y, cosSq.y) * viewPosition.yz;
#endif
    // Apply projection
    let projX = eyeProjection * vec4f(rotatedX.x, 0, rotatedX.y, 1);
    let projY = eyeProjection * vec4f(0, rotatedY.x, rotatedY.y, 1);
    // We really do be `max(..., 0.01)` all through this to get rid of them pesky zeros
    var projPosition = vec2f(projX.x / max(projX.w, 0.01), projY.y / max(projY.w, 0.01));
    // Override with screen extents if rotation invalid (occurs when inside the sphere)
    projPosition = select(vertexInputs.position.xy, projPosition, cosSq > vec2(0.01));

    // Convert to NDC 0->1 space and scale to the tile resolution
    let halfTileRes = uniforms.tileMaskResolution.xy / 2.0;
    var tilePosition = (projPosition + 1.0) * halfTileRes;
    // Round to a whole tile boundary with a bit of wiggle room
    tilePosition = select(floor(tilePosition) - 0.01, ceil(tilePosition) + 0.01, vertexInputs.position.xy > vec2f(0));

    // We don't care about depth and don't want it to be clipped so set Z to 0
    vertexOutputs.position = vec4f(tilePosition / halfTileRes - 1.0, 0, 1);
    // the masks of a tile: the batches of each eye
    vertexOutputs.vOffset = eye * u32(uniforms.tileMaskEyes.y) + lightIndex / CLUSTLIGHT_BATCH;
    vertexOutputs.vMask = 1u << (lightIndex % CLUSTLIGHT_BATCH);
}
