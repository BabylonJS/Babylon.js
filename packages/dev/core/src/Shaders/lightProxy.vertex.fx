attribute vec3 position;
flat varying vec2 vLimits;
flat varying highp uint vMask;

// Uniforms
#include<__decl__sceneVertex>

uniform sampler2D lightDataTexture;
uniform vec3 tileMaskResolution;
// (eyes, batches per eye): with a camera rendering both eyes at once (multiview), each light has an instance per eye
uniform vec2 tileMaskEyes;
// the view of the second eye from the view space of the first eye (the view of the pass), and its projection
uniform mat4 secondEyeView;
uniform mat4 secondEyeProjection;

#include<clusteredLightingFunctions>

void main(void) {
    int eyes = int(tileMaskEyes.x);
    int lightIndex = gl_InstanceID / eyes;
    int eye = gl_InstanceID - lightIndex * eyes;
    ClusteredLight light = getClusteredLight(lightDataTexture, lightIndex);
    float range = light.vLightFalloff.x;

    // Disabled lights have a negative range: collapse the proxy so it does not add the light to any tile
    if (range < 0.0) {
        gl_Position = vec4(0, 0, 0, 1);
        vMask = 0u;
        return;
    }

    vec4 viewPosition = view * vec4(light.vLightData.xyz, 1);
    mat4 eyeProjection = projection;
    if (eye > 0) {
        viewPosition = secondEyeView * viewPosition;
        eyeProjection = secondEyeProjection;
    }
    vec4 viewPositionSq = viewPosition * viewPosition;

    // Squared distance for both XZ and YZ
    vec2 distSq = viewPositionSq.xy + viewPositionSq.z;
    // Compute the horizontal and vertical angles to rotate by to get the sphere horizon positions
    vec2 sinSq = (range * range) / distSq;
    // Rotation is multiplied by cos (cos^2 and sin*cos) to scale down the vector after rotation
    vec2 cosSq = max(1.0 - sinSq, 0.01);
    // Flip the sin values (reversing rotation) if the position is negative
    vec2 sinCos = position.xy * sqrt(sinSq * cosSq);

    // Apply rotation
#ifdef RIGHT_HANDED
    vec2 rotatedX = mat2(cosSq.x, sinCos.x, -sinCos.x, cosSq.x) * viewPosition.xz;
    vec2 rotatedY = mat2(cosSq.y, sinCos.y, -sinCos.y, cosSq.y) * viewPosition.yz;
#else
    vec2 rotatedX = mat2(cosSq.x, -sinCos.x, sinCos.x, cosSq.x) * viewPosition.xz;
    vec2 rotatedY = mat2(cosSq.y, -sinCos.y, sinCos.y, cosSq.y) * viewPosition.yz;
#endif
    // Apply projection
    vec4 projX = eyeProjection * vec4(rotatedX.x, 0, rotatedX.y, 1);
    vec4 projY = eyeProjection * vec4(0, rotatedY.x, rotatedY.y, 1);
    // We really do be `max(..., 0.01)` all through this to get rid of them pesky zeros
    vec2 projPosition = vec2(projX.x / max(projX.w, 0.01), projY.y / max(projY.w, 0.01));
    // Override with screen extents if rotation invalid (occurs when inside the sphere)
    projPosition = mix(position.xy, projPosition, greaterThan(cosSq, vec2(0.01)));

    // Convert to NDC 0->1 space and scale to the tile resolution
    vec2 halfTileRes = tileMaskResolution.xy / 2.0;
    vec2 tilePosition = (projPosition + 1.0) * halfTileRes;
    // Round to a whole tile boundary with a bit of wiggle room
    tilePosition = mix(floor(tilePosition) - 0.01, ceil(tilePosition) + 0.01, greaterThan(position.xy, vec2(0)));
    // Reposition vertically based on current batch (after the batches of the eyes before)
    float offset = float(eye * int(tileMaskEyes.y) + lightIndex / CLUSTLIGHT_BATCH) * tileMaskResolution.y;
    tilePosition.y = (tilePosition.y + offset) / tileMaskResolution.z;

    // We don't care about depth and don't want it to be clipped so set Z to 0
    gl_Position = vec4(tilePosition / halfTileRes - 1.0, 0, 1);
    vLimits = vec2(offset, offset + tileMaskResolution.y);
    vMask = 1u << (lightIndex % CLUSTLIGHT_BATCH);
}
