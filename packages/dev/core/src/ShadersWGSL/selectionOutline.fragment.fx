// samplers
var maskSamplerSampler: sampler;
var maskSampler: texture_2d<f32>;
#ifdef OUTLINELAYER_DEPTH_OCCLUSION
var depthSamplerSampler: sampler;
var depthSampler: texture_2d<f32>;
#endif

// varyings
varying vUV: vec2f;

// uniforms
uniform screenSize: vec2f;
#ifdef OUTLINELAYER_COLORS
uniform outlineColors: array<vec4f, OUTLINELAYER_MAX_COLORS>;
// 1 when pixels without outline still change the destination with the blend state of compose, so they need their color too
uniform outlineColorEveryPixel: f32;
#else
uniform outlineColor: vec3f;
#endif
uniform outlineThickness: f32;
#ifdef OUTLINELAYER_DEPTH_OCCLUSION
uniform occlusionStrength: f32;
uniform occlusionThreshold: f32;
#endif
#ifdef OUTLINELAYER_DEPTH_ORDER
// 1, or -1 when the mask stores camera space Z of a right-handed camera, which decreases away from it
uniform outlineDepthSign: f32;
#endif

#define CUSTOM_FRAGMENT_DEFINITIONS

#ifdef OUTLINELAYER_COLORS
// The blue channel, which holds the color index, of the selected texel that weighs most in a bilinear sample of the mask at
// uv. Each texel is read at its center, so its color index is not blended with its neighbors': a blend of indices 0 and 7
// would read as 4.
fn outlineColorChannel(uv: vec2f) -> f32 {
    let position: vec2f = uv * uniforms.screenSize - 0.5;
    let base: vec2f = floor(position);
    let weights: vec2f = position - base;
    var bestWeight: f32 = -1.0;
    var color: f32 = 0.0;
    for (var i: i32 = 0; i < 4; i++) {
        let corner: vec2f = vec2f(f32(i % 2), f32(i / 2));
        let mask: vec4f = textureSampleLevel(maskSampler, maskSamplerSampler, (base + corner + 0.5) / uniforms.screenSize, 0.0);
        let axisWeights: vec2f = mix(1.0 - weights, weights, corner);
        let weight: f32 = axisWeights.x * axisWeights.y;
        if (mask.r >= 0.5 && weight > bestWeight) {
            bestWeight = weight;
            color = mask.b;
        }
    }
    return color;
}
#endif

#ifdef OUTLINELAYER_SAMPLING_ANTIALIASED
// Largest outline thickness, in mask texels, that the search below covers
const OUTLINELAYER_MAX_THICKNESS: f32 = 31.0;
// Rows (and columns) the search can visit: 2 * (OUTLINELAYER_MAX_THICKNESS + 1) + 1
const OUTLINELAYER_MAX_SEARCH_STEPS: i32 = 65;

// Visits offsets 0, 1, -1, 2, -2, ... so the nearest rows and columns come first
fn outlineSearchOffset(i: i32) -> f32 {
    let fi: f32 = f32(i);
    return select(-(fi + 1.0) * 0.5, fi * 0.5, (i % 2) == 0);
}

fn outlineSelectionId(mask: vec2f) -> f32 {
    return floor(mask.r + 0.5);
}

#ifdef OUTLINELAYER_DEPTH_OCCLUSION
// 1 if the selection texel at uv is hidden in the scene, 0 if it is visible. Any of its 3x3 neighbors of the same
// selection counts: along silhouettes the depth of a single texel is not reliable.
fn outlineSelectionHidden(uv: vec2f, id: f32, texelSize: vec2f) -> f32 {
    var hidden: f32 = 1.0;
    for (var i: i32 = 0; i < 9; i++) {
        let neighborUV: vec2f = uv + vec2f(f32(i % 3 - 1), f32(i / 3 - 1)) * texelSize;
        let maskNeighbor: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, neighborUV, 0.0).rg;
        if (outlineSelectionId(maskNeighbor) == id) {
            hidden = min(hidden, step(uniforms.occlusionThreshold, abs(maskNeighbor.g - textureSampleLevel(depthSampler, depthSamplerSampler, neighborUV, 0.0).r)));
        }
    }
    return hidden;
}
#endif

#ifdef OUTLINELAYER_DEPTH_ORDER
// The depth stored in the mask, as a value that grows away from the camera
fn outlineDepthKey(mask: vec2f) -> f32 {
    return mask.g * uniforms.outlineDepthSign;
}

// The depth of the surface of the texel at uv at its boundary with the texel at uv + stepUV, extrapolated from the two
// texels behind it, so sloped surfaces compare at the same place. It only extrapolates along one surface: the three texels
// must belong to the same selection and change depth at the same rate. Two meshes of one selection at different depths,
// or a crease, change the rate, and the texel's own depth is used.
fn outlineBoundaryDepth(uv: vec2f, mask: vec2f, stepUV: vec2f) -> f32 {
    let id: f32 = outlineSelectionId(mask);
    var depth: f32 = outlineDepthKey(mask);
    let maskBehind: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, uv - stepUV, 0.0).rg;
    let maskBeyond: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, uv - 2.0 * stepUV, 0.0).rg;
    if (outlineSelectionId(maskBehind) == id && outlineSelectionId(maskBeyond) == id) {
        let slope: f32 = depth - outlineDepthKey(maskBehind);
        let slopeBehind: f32 = outlineDepthKey(maskBehind) - outlineDepthKey(maskBeyond);
        if (abs(slope - slopeBehind) <= 0.25 * max(abs(slope), abs(slopeBehind))) {
            depth += 0.5 * slope;
        }
    }
    return depth;
}
#endif

// Whether the texel at uv, of another selection than idInside, touches selection idInside (one of its four neighbors
// belongs to it) and owns the boundary between them. With depth order, the nearer side owns each boundary (ties go to the
// higher id). Both sides estimate their depths at the boundary itself from the same texels, so every boundary has one
// owner whichever side evaluates it, even between sloped surfaces. Without depth order, both sides share it.
fn outlineOwnsBoundary(uv: vec2f, mask: vec2f, idInside: f32, texelSize: vec2f) -> bool {
    let id: f32 = outlineSelectionId(mask);
    var owns: bool = false;
    for (var i: i32 = 0; i < 4; i++) {
        let stepUV: vec2f = select(select(select(vec2f(0.0, -1.0), vec2f(0.0, 1.0), i == 2), vec2f(-1.0, 0.0), i == 1), vec2f(1.0, 0.0), i == 0) * texelSize;
        let maskNeighbor: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, uv + stepUV, 0.0).rg;
        if (outlineSelectionId(maskNeighbor) == idInside) {
#ifdef OUTLINELAYER_DEPTH_ORDER
            let depth: f32 = outlineBoundaryDepth(uv, mask, stepUV);
            let depthNeighbor: f32 = outlineBoundaryDepth(uv + stepUV, maskNeighbor, -stepUV);
            if (depth < depthNeighbor || (depth == depthNeighbor && id > idInside)) {
                owns = true;
            }
#else
            owns = true;
#endif
        }
    }
    return owns;
}

struct OutlineSearchResult {
    nearest: f32,
    uv: vec2f,
    mask: vec2f,
};

// Finds the nearest texel whose outline covers the pixel of the given mask texel, and returns its distance, increased by
// half the thickness when the outline only covers this pixel for half of it. Only texels closer than thickness + 1 count.
// With visibleOnly, only texels of a selection visible in the scene count.
fn outlineSearch(centerTexel: vec2f, maskCenter: vec2f, thickness: f32, texelSize: vec2f, visibleOnly: bool) -> OutlineSearchResult {
    let idCenter: f32 = outlineSelectionId(maskCenter);
    var result: OutlineSearchResult;
    result.nearest = thickness + 1.0;
    result.uv = centerTexel * texelSize;
    result.mask = maskCenter;

    for (var row: i32 = 0; row < OUTLINELAYER_MAX_SEARCH_STEPS; row++) {
        let y: f32 = outlineSearchOffset(row);
        if (abs(y) >= result.nearest) {
            break;
        }
        let rowHalfWidth: f32 = sqrt(result.nearest * result.nearest - y * y);
        for (var column: i32 = 0; column < OUTLINELAYER_MAX_SEARCH_STEPS; column++) {
            let x: f32 = outlineSearchOffset(column);
            if (abs(x) >= rowHalfWidth) {
                break;
            }
            let offset: vec2f = vec2f(x, y);
            let sampleUV: vec2f = (centerTexel + offset) * texelSize;
            let maskSample: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, sampleUV, 0.0).rg;
            let idSample: f32 = outlineSelectionId(maskSample);
            if (idSample == 0.0 || idSample == idCenter) {
                continue;
            }
            var key: f32 = length(offset);
            if (idCenter != 0.0) {
                // A selected pixel only gets the outline of another selection across a boundary the two share
                if (!outlineOwnsBoundary(sampleUV, maskSample, idCenter, texelSize)) {
                    continue;
                }
#ifndef OUTLINELAYER_DEPTH_ORDER
                // Without depth testing the mask cannot tell which side is in front, so the boundary is shared: each side
                // draws half the thickness
                key += thickness * 0.5;
#endif
            }
            if (key >= result.nearest) {
                continue;
            }
#ifdef OUTLINELAYER_DEPTH_OCCLUSION
            if (visibleOnly && outlineSelectionHidden(sampleUV, idSample, texelSize) > 0.0) {
                continue;
            }
#endif
            result.nearest = key;
            result.uv = sampleUV;
            result.mask = maskSample;
        }
    }

    return result;
}
#endif

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {

#define CUSTOM_FRAGMENT_MAIN_BEGIN

#ifdef OUTLINELAYER_SAMPLING_ANTIALIASED
    let texelSize: vec2f = 1.0 / uniforms.screenSize;
    let thickness: f32 = clamp(uniforms.outlineThickness, 0.0, OUTLINELAYER_MAX_THICKNESS);

    // Work on the mask texel grid and sample texel centers, so selection ids are read exactly instead of interpolated
    let centerTexel: vec2f = floor(fragmentInputs.vUV * uniforms.screenSize) + 0.5;
    let maskCenter: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, centerTexel * texelSize, 0.0).rg;

    // A texel center at distance d lies d - 0.5 from the mask edge, so a band thickness wide that starts at the edge
    // covers this pixel by thickness + 1 - d
    let found: OutlineSearchResult = outlineSearch(centerTexel, maskCenter, thickness, texelSize, false);
    var finalOutlineMask: f32 = clamp(thickness + 1.0 - found.nearest, 0.0, 1.0);
#ifdef OUTLINELAYER_COLORS
    // The outline takes the color of the selection texel it comes from
    var colorUV: vec2f = found.uv;
#endif

#ifdef OUTLINELAYER_DEPTH_OCCLUSION
    if (finalOutlineMask > 0.0) {
        // The outline is visible where the pixel it covers is visible, or where the selection it comes from is visible
        let centerHidden: f32 = step(uniforms.occlusionThreshold, abs(maskCenter.g - textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV, 0.0).r));
        if (centerHidden > 0.0 && outlineSelectionHidden(found.uv, outlineSelectionId(found.mask), texelSize) > 0.0) {
            // The nearest selection is hidden here, but a farther visible one may still reach this pixel
            let foundVisible: OutlineSearchResult = outlineSearch(centerTexel, maskCenter, thickness, texelSize, true);
            let visibleOutlineMask: f32 = clamp(thickness + 1.0 - foundVisible.nearest, 0.0, 1.0);
            let hiddenOutlineMask: f32 = finalOutlineMask * (1.0 - uniforms.occlusionStrength);
            if (visibleOutlineMask >= hiddenOutlineMask) {
                finalOutlineMask = visibleOutlineMask;
#ifdef OUTLINELAYER_COLORS
                colorUV = foundVisible.uv;
#endif
            } else {
                finalOutlineMask = hiddenOutlineMask;
            }
        }
    }
#endif
#else
    let texelSize: vec2f = 1.0 / uniforms.screenSize;
    let sampleOffset: vec2f = texelSize * uniforms.outlineThickness;

    // sample mask texture for edge detection
    // sample mask texture at center and neighboring pixels
#if defined(OUTLINELAYER_SAMPLING_TRIDIRECTIONAL) || defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
    let maskTopCenter: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(0.0, sampleOffset.y), 0.0).rg;
    let maskTopRight: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + sampleOffset, 0.0).rg;

    let maskMiddleCenter: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV, 0.0).rg;
    let maskMiddleRight: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(sampleOffset.x, 0.0), 0.0).rg;
#endif
#if defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
    let maskTopLeft: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(-sampleOffset.x, sampleOffset.y), 0.0).rg;

    let maskMiddleLeft: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(-sampleOffset.x, 0.0), 0.0).rg;

    let maskBottomRight: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(sampleOffset.x, -sampleOffset.y), 0.0).rg;
    let maskBottomCenter: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(0.0, -sampleOffset.y), 0.0).rg;
    let maskBottomLeft: vec2f = textureSampleLevel(maskSampler, maskSamplerSampler, fragmentInputs.vUV + vec2f(-sampleOffset.x, -sampleOffset.y), 0.0).rg;
#endif

    // compute outline mask
#ifdef OUTLINELAYER_SAMPLING_TRIDIRECTIONAL
    // gradient magnitude edge detection
    let gradient: vec3f = vec3f(
        maskMiddleCenter.r - maskMiddleRight.r,
        maskMiddleCenter.r - maskTopCenter.r,
        maskMiddleCenter.r - maskTopRight.r
    );
    let edgeStrength: f32 = length(gradient);
#elif defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
    let gradientX: f32 =
        (maskTopLeft.r + 2.0 * maskMiddleLeft.r + maskBottomLeft.r) -
        (maskTopRight.r + 2.0 * maskMiddleRight.r + maskBottomRight.r);
    let gradientY: f32 =
        (maskBottomLeft.r + 2.0 * maskBottomCenter.r + maskBottomRight.r) -
        (maskTopLeft.r + 2.0 * maskTopCenter.r + maskTopRight.r);
    let edgeStrength: f32 = length(vec2f(gradientX, gradientY));
#endif
    let outlineMask: f32 = step(0.5, edgeStrength); // 0.5 is the outline threshold

    var finalOutlineMask: f32 = outlineMask;

#ifdef OUTLINELAYER_COLORS
    // The outline takes the color of the pixel's own selection or, outside the selections, of the sampled neighbor with the
    // highest selection id
    var colorUV: vec2f = fragmentInputs.vUV;
    var colorId: f32 = maskMiddleCenter.r;
    if (colorId < 0.5) {
        if (maskTopCenter.r > colorId) {
            colorId = maskTopCenter.r;
            colorUV = fragmentInputs.vUV + vec2f(0.0, sampleOffset.y);
        }
        if (maskTopRight.r > colorId) {
            colorId = maskTopRight.r;
            colorUV = fragmentInputs.vUV + sampleOffset;
        }
        if (maskMiddleRight.r > colorId) {
            colorId = maskMiddleRight.r;
            colorUV = fragmentInputs.vUV + vec2f(sampleOffset.x, 0.0);
        }
#ifdef OUTLINELAYER_SAMPLING_OCTADIRECTIONAL
        if (maskTopLeft.r > colorId) {
            colorId = maskTopLeft.r;
            colorUV = fragmentInputs.vUV + vec2f(-sampleOffset.x, sampleOffset.y);
        }
        if (maskMiddleLeft.r > colorId) {
            colorId = maskMiddleLeft.r;
            colorUV = fragmentInputs.vUV + vec2f(-sampleOffset.x, 0.0);
        }
        if (maskBottomRight.r > colorId) {
            colorId = maskBottomRight.r;
            colorUV = fragmentInputs.vUV + vec2f(sampleOffset.x, -sampleOffset.y);
        }
        if (maskBottomCenter.r > colorId) {
            colorId = maskBottomCenter.r;
            colorUV = fragmentInputs.vUV + vec2f(0.0, -sampleOffset.y);
        }
        if (maskBottomLeft.r > colorId) {
            colorId = maskBottomLeft.r;
            colorUV = fragmentInputs.vUV + vec2f(-sampleOffset.x, -sampleOffset.y);
        }
#endif
    }
#endif

#ifdef OUTLINELAYER_DEPTH_OCCLUSION
    if (outlineMask > 0.0) {
        // sample depth texture for depth-based occlusion
#if defined(OUTLINELAYER_SAMPLING_TRIDIRECTIONAL) || defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        let depthTopCenter: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(0.0, sampleOffset.y), 0.0).r;
        let depthTopRight: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + sampleOffset, 0.0).r;

        let depthMiddleCenter: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV, 0.0).r;
        let depthMiddleRight: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(sampleOffset.x, 0.0), 0.0).r;
#endif
#if defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        let depthTopLeft: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(-sampleOffset.x, sampleOffset.y), 0.0).r;

        let depthMiddleLeft: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(-sampleOffset.x, 0.0), 0.0).r;

        let depthBottomRight: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(sampleOffset.x, -sampleOffset.y), 0.0).r;
        let depthBottomCenter: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(0.0, -sampleOffset.y), 0.0).r;
        let depthBottomLeft: f32 = textureSampleLevel(depthSampler, depthSamplerSampler, fragmentInputs.vUV + vec2f(-sampleOffset.x, -sampleOffset.y), 0.0).r;
#endif

        // compute occlusion factor based on depth differences
#if defined(OUTLINELAYER_SAMPLING_TRIDIRECTIONAL) || defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        let occlusionTopCenter: f32 = step(uniforms.occlusionThreshold, abs(maskTopCenter.g - depthTopCenter));
        let occlusionTopRight: f32 = step(uniforms.occlusionThreshold, abs(maskTopRight.g - depthTopRight));

        let occlusionMiddleCenter: f32 = step(uniforms.occlusionThreshold, abs(maskMiddleCenter.g - depthMiddleCenter));
        let occlusionMiddleRight: f32 = step(uniforms.occlusionThreshold, abs(maskMiddleRight.g - depthMiddleRight));
#endif
#if defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        let occlusionTopLeft: f32 = step(uniforms.occlusionThreshold, abs(maskTopLeft.g - depthTopLeft));

        let occlusionMiddleLeft: f32 = step(uniforms.occlusionThreshold, abs(maskMiddleLeft.g - depthMiddleLeft));

        let occlusionBottomRight: f32 = step(uniforms.occlusionThreshold, abs(maskBottomRight.g - depthBottomRight));
        let occlusionBottomCenter: f32 = step(uniforms.occlusionThreshold, abs(maskBottomCenter.g - depthBottomCenter));
        let occlusionBottomLeft: f32 = step(uniforms.occlusionThreshold, abs(maskBottomLeft.g - depthBottomLeft));
#endif

        var occlusionFactor: f32 = occlusionMiddleCenter;
#ifdef OUTLINELAYER_SAMPLING_TRIDIRECTIONAL
        occlusionFactor = min(occlusionFactor, occlusionTopCenter);
        occlusionFactor = min(occlusionFactor, occlusionTopRight);
        occlusionFactor = min(occlusionFactor, occlusionMiddleRight);
#elif defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        occlusionFactor = min(occlusionFactor, occlusionTopCenter);
        occlusionFactor = min(occlusionFactor, occlusionTopRight);
        occlusionFactor = min(occlusionFactor, occlusionTopLeft);
        occlusionFactor = min(occlusionFactor, occlusionMiddleRight);
        occlusionFactor = min(occlusionFactor, occlusionMiddleLeft);
        occlusionFactor = min(occlusionFactor, occlusionBottomRight);
        occlusionFactor = min(occlusionFactor, occlusionBottomCenter);
        occlusionFactor = min(occlusionFactor, occlusionBottomLeft);
#endif

        finalOutlineMask *= 1.0 - uniforms.occlusionStrength * occlusionFactor;
    }
#endif
#endif

#ifdef OUTLINELAYER_COLORS
    // Only pixels that show their color look it up: the mask pass stores the color index in the blue channel, as
    // colorIndex / (OUTLINELAYER_MAX_COLORS - 1)
    var outlineColor: vec3f = uniforms.outlineColors[0].rgb;
    if (finalOutlineMask > 0.0 || uniforms.outlineColorEveryPixel > 0.0) {
        let colorIndex: i32 = i32(floor(outlineColorChannel(colorUV) * f32(OUTLINELAYER_MAX_COLORS - 1) + 0.5));
        outlineColor = uniforms.outlineColors[clamp(colorIndex, 0, OUTLINELAYER_MAX_COLORS - 1)].rgb;
    }
#else
    let outlineColor: vec3f = uniforms.outlineColor;
#endif

    fragmentOutputs.color = vec4f(outlineColor, finalOutlineMask);

#define CUSTOM_FRAGMENT_MAIN_END
}
