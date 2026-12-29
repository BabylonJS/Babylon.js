// samplers
uniform sampler2D maskSampler;
#ifdef OUTLINELAYER_DEPTH_OCCLUSION
uniform sampler2D depthSampler;
#endif

// varyings
varying vec2 vUV;

// uniforms
uniform vec2 screenSize;
#ifdef OUTLINELAYER_COLORS
uniform vec4 outlineColors[OUTLINELAYER_MAX_COLORS];
// 1 when pixels without outline still change the destination with the blend state of compose, so they need their color too
uniform float outlineColorEveryPixel;
#else
uniform vec3 outlineColor;
#endif
uniform float outlineThickness;
#ifdef OUTLINELAYER_DEPTH_OCCLUSION
uniform float occlusionStrength;
uniform float occlusionThreshold;
#endif
#ifdef OUTLINELAYER_DEPTH_ORDER
// 1, or -1 when the mask stores camera space Z of a right-handed camera, which decreases away from it
uniform float outlineDepthSign;
#endif

#define CUSTOM_FRAGMENT_DEFINITIONS

#ifdef OUTLINELAYER_COLORS
// The blue channel, which holds the color index, of the selected texel that weighs most in a bilinear sample of the mask at
// uv. Each texel is read at its center, so its color index is not blended with its neighbors': a blend of indices 0 and 7
// would read as 4.
float outlineColorChannel(vec2 uv) {
    vec2 position = uv * screenSize - 0.5;
    vec2 base = floor(position);
    vec2 weights = position - base;
    float bestWeight = -1.0;
    float color = 0.0;
    for (int i = 0; i < 4; ++i) {
        vec2 corner = vec2(float(i - (i / 2) * 2), float(i / 2));
        vec4 mask = texture2D(maskSampler, (base + corner + 0.5) / screenSize);
        vec2 axisWeights = mix(1.0 - weights, weights, corner);
        float weight = axisWeights.x * axisWeights.y;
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
#define OUTLINELAYER_MAX_THICKNESS 31.0
// Rows (and columns) the search can visit: 2 * (OUTLINELAYER_MAX_THICKNESS + 1) + 1
#define OUTLINELAYER_MAX_SEARCH_STEPS 65

// Visits offsets 0, 1, -1, 2, -2, ... so the nearest rows and columns come first
float outlineSearchOffset(int i) {
    float fi = float(i);
    return mod(fi, 2.0) == 0.0 ? fi * 0.5 : -(fi + 1.0) * 0.5;
}

float outlineSelectionId(vec2 mask) {
    return floor(mask.r + 0.5);
}

#ifdef OUTLINELAYER_DEPTH_OCCLUSION
// 1 if the selection texel at uv is hidden in the scene, 0 if it is visible. Any of its 3x3 neighbors of the same
// selection counts: along silhouettes the depth of a single texel is not reliable.
float outlineSelectionHidden(vec2 uv, float id, vec2 texelSize) {
    float hidden = 1.0;
    for (int i = 0; i < 9; ++i) {
        vec2 neighborUV = uv + vec2(float(i - (i / 3) * 3 - 1), float(i / 3 - 1)) * texelSize;
        vec2 maskNeighbor = texture2D(maskSampler, neighborUV).rg;
        if (outlineSelectionId(maskNeighbor) == id) {
            hidden = min(hidden, step(occlusionThreshold, abs(maskNeighbor.g - texture2D(depthSampler, neighborUV).r)));
        }
    }
    return hidden;
}
#endif

#ifdef OUTLINELAYER_DEPTH_ORDER
// The depth stored in the mask, as a value that grows away from the camera
float outlineDepthKey(vec2 mask) {
    return mask.g * outlineDepthSign;
}

// The depth of the surface of the texel at uv at its boundary with the texel at uv + stepUV, extrapolated from the two
// texels behind it, so sloped surfaces compare at the same place. It only extrapolates along one surface: the three texels
// must belong to the same selection and change depth at the same rate. Two meshes of one selection at different depths,
// or a crease, change the rate, and the texel's own depth is used.
float outlineBoundaryDepth(vec2 uv, vec2 mask, vec2 stepUV) {
    float id = outlineSelectionId(mask);
    float depth = outlineDepthKey(mask);
    vec2 maskBehind = texture2D(maskSampler, uv - stepUV).rg;
    vec2 maskBeyond = texture2D(maskSampler, uv - 2.0 * stepUV).rg;
    if (outlineSelectionId(maskBehind) == id && outlineSelectionId(maskBeyond) == id) {
        float slope = depth - outlineDepthKey(maskBehind);
        float slopeBehind = outlineDepthKey(maskBehind) - outlineDepthKey(maskBeyond);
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
bool outlineOwnsBoundary(vec2 uv, vec2 mask, float idInside, vec2 texelSize) {
    float id = outlineSelectionId(mask);
    bool owns = false;
    for (int i = 0; i < 4; ++i) {
        vec2 stepUV = (i == 0 ? vec2(1.0, 0.0) : (i == 1 ? vec2(-1.0, 0.0) : (i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)))) * texelSize;
        vec2 maskNeighbor = texture2D(maskSampler, uv + stepUV).rg;
        if (outlineSelectionId(maskNeighbor) == idInside) {
#ifdef OUTLINELAYER_DEPTH_ORDER
            float depth = outlineBoundaryDepth(uv, mask, stepUV);
            float depthNeighbor = outlineBoundaryDepth(uv + stepUV, maskNeighbor, -stepUV);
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

// Finds the nearest texel whose outline covers the pixel of the given mask texel, and returns its distance, increased by
// half the thickness when the outline only covers this pixel for half of it. Only texels closer than thickness + 1 count.
// With visibleOnly, only texels of a selection visible in the scene count.
float outlineSearch(vec2 centerTexel, vec2 maskCenter, float thickness, vec2 texelSize, bool visibleOnly, out vec2 nearestUV, out vec2 maskNearest) {
    float idCenter = outlineSelectionId(maskCenter);
    float nearest = thickness + 1.0;
    nearestUV = centerTexel * texelSize;
    maskNearest = maskCenter;

    for (int row = 0; row < OUTLINELAYER_MAX_SEARCH_STEPS; ++row) {
        float y = outlineSearchOffset(row);
        if (abs(y) >= nearest) {
            break;
        }
        float rowHalfWidth = sqrt(nearest * nearest - y * y);
        for (int column = 0; column < OUTLINELAYER_MAX_SEARCH_STEPS; ++column) {
            float x = outlineSearchOffset(column);
            if (abs(x) >= rowHalfWidth) {
                break;
            }
            vec2 offset = vec2(x, y);
            vec2 sampleUV = (centerTexel + offset) * texelSize;
            vec2 maskSample = texture2D(maskSampler, sampleUV).rg;
            float idSample = outlineSelectionId(maskSample);
            if (idSample == 0.0 || idSample == idCenter) {
                continue;
            }
            float key = length(offset);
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
            if (key >= nearest) {
                continue;
            }
#ifdef OUTLINELAYER_DEPTH_OCCLUSION
            if (visibleOnly && outlineSelectionHidden(sampleUV, idSample, texelSize) > 0.0) {
                continue;
            }
#endif
            nearest = key;
            nearestUV = sampleUV;
            maskNearest = maskSample;
        }
    }

    return nearest;
}
#endif

void main(void) {

#define CUSTOM_FRAGMENT_MAIN_BEGIN

#ifdef OUTLINELAYER_SAMPLING_ANTIALIASED
    vec2 texelSize = 1.0 / screenSize;
    float thickness = clamp(outlineThickness, 0.0, OUTLINELAYER_MAX_THICKNESS);

    // Work on the mask texel grid and sample texel centers, so selection ids are read exactly instead of interpolated
    vec2 centerTexel = floor(vUV * screenSize) + 0.5;
    vec2 maskCenter = texture2D(maskSampler, centerTexel * texelSize).rg;

    // A texel center at distance d lies d - 0.5 from the mask edge, so a band thickness wide that starts at the edge
    // covers this pixel by thickness + 1 - d
    vec2 nearestUV;
    vec2 maskNearest;
    float nearest = outlineSearch(centerTexel, maskCenter, thickness, texelSize, false, nearestUV, maskNearest);
    float finalOutlineMask = clamp(thickness + 1.0 - nearest, 0.0, 1.0);
#ifdef OUTLINELAYER_COLORS
    // The outline takes the color of the selection texel it comes from
    vec2 colorUV = nearestUV;
#endif

#ifdef OUTLINELAYER_DEPTH_OCCLUSION
    if (finalOutlineMask > 0.0) {
        // The outline is visible where the pixel it covers is visible, or where the selection it comes from is visible
        float centerHidden = step(occlusionThreshold, abs(maskCenter.g - texture2D(depthSampler, vUV).r));
        if (centerHidden > 0.0 && outlineSelectionHidden(nearestUV, outlineSelectionId(maskNearest), texelSize) > 0.0) {
            // The nearest selection is hidden here, but a farther visible one may still reach this pixel
            vec2 visibleUV;
            vec2 maskVisible;
            float nearestVisible = outlineSearch(centerTexel, maskCenter, thickness, texelSize, true, visibleUV, maskVisible);
            float visibleOutlineMask = clamp(thickness + 1.0 - nearestVisible, 0.0, 1.0);
            float hiddenOutlineMask = finalOutlineMask * (1.0 - occlusionStrength);
            if (visibleOutlineMask >= hiddenOutlineMask) {
                finalOutlineMask = visibleOutlineMask;
#ifdef OUTLINELAYER_COLORS
                colorUV = visibleUV;
#endif
            } else {
                finalOutlineMask = hiddenOutlineMask;
            }
        }
    }
#endif
#else
    vec2 texelSize = 1.0 / screenSize;
    vec2 sampleOffset = texelSize * outlineThickness;

    // sample mask texture for edge detection

    // sample mask texture at center and neighboring pixels
#if defined(OUTLINELAYER_SAMPLING_TRIDIRECTIONAL) || defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
    vec2 maskTopCenter = texture2D(maskSampler, vUV + vec2(0.0, sampleOffset.y)).rg;
    vec2 maskTopRight = texture2D(maskSampler, vUV + sampleOffset).rg;

    vec2 maskMiddleCenter = texture2D(maskSampler, vUV).rg;
    vec2 maskMiddleRight = texture2D(maskSampler, vUV + vec2(sampleOffset.x, 0.0)).rg;
#endif
#if defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
    vec2 maskTopLeft = texture2D(maskSampler, vUV + vec2(-sampleOffset.x, sampleOffset.y)).rg;

    vec2 maskMiddleLeft = texture2D(maskSampler, vUV + vec2(-sampleOffset.x, 0.0)).rg;

    vec2 maskBottomRight = texture2D(maskSampler, vUV + vec2(sampleOffset.x, -sampleOffset.y)).rg;
    vec2 maskBottomCenter = texture2D(maskSampler, vUV + vec2(0.0, -sampleOffset.y)).rg;
    vec2 maskBottomLeft = texture2D(maskSampler, vUV + vec2(-sampleOffset.x, -sampleOffset.y)).rg;
#endif
    
    // compute outline mask
#ifdef OUTLINELAYER_SAMPLING_TRIDIRECTIONAL
    // gradient magnitude edge detection
    vec3 gradient = vec3(
        maskMiddleCenter.r - maskMiddleRight.r,
        maskMiddleCenter.r - maskTopCenter.r,
        maskMiddleCenter.r - maskTopRight.r
    );
    float edgeStrength = length(gradient);
#elif defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
    float gradientX =
        (maskTopLeft.r + 2.0 * maskMiddleLeft.r + maskBottomLeft.r) -
        (maskTopRight.r + 2.0 * maskMiddleRight.r + maskBottomRight.r);
    float gradientY =
        (maskBottomLeft.r + 2.0 * maskBottomCenter.r + maskBottomRight.r) -
        (maskTopLeft.r + 2.0 * maskTopCenter.r + maskTopRight.r);
    float edgeStrength = length(vec2(gradientX, gradientY));
#endif
    float outlineMask = step(0.5, edgeStrength); // 0.5 is the outline threshold

    float finalOutlineMask = outlineMask;

#ifdef OUTLINELAYER_COLORS
    // The outline takes the color of the pixel's own selection or, outside the selections, of the sampled neighbor with the
    // highest selection id
    vec2 colorUV = vUV;
    float colorId = maskMiddleCenter.r;
    if (colorId < 0.5) {
        if (maskTopCenter.r > colorId) {
            colorId = maskTopCenter.r;
            colorUV = vUV + vec2(0.0, sampleOffset.y);
        }
        if (maskTopRight.r > colorId) {
            colorId = maskTopRight.r;
            colorUV = vUV + sampleOffset;
        }
        if (maskMiddleRight.r > colorId) {
            colorId = maskMiddleRight.r;
            colorUV = vUV + vec2(sampleOffset.x, 0.0);
        }
#ifdef OUTLINELAYER_SAMPLING_OCTADIRECTIONAL
        if (maskTopLeft.r > colorId) {
            colorId = maskTopLeft.r;
            colorUV = vUV + vec2(-sampleOffset.x, sampleOffset.y);
        }
        if (maskMiddleLeft.r > colorId) {
            colorId = maskMiddleLeft.r;
            colorUV = vUV + vec2(-sampleOffset.x, 0.0);
        }
        if (maskBottomRight.r > colorId) {
            colorId = maskBottomRight.r;
            colorUV = vUV + vec2(sampleOffset.x, -sampleOffset.y);
        }
        if (maskBottomCenter.r > colorId) {
            colorId = maskBottomCenter.r;
            colorUV = vUV + vec2(0.0, -sampleOffset.y);
        }
        if (maskBottomLeft.r > colorId) {
            colorId = maskBottomLeft.r;
            colorUV = vUV + vec2(-sampleOffset.x, -sampleOffset.y);
        }
#endif
    }
#endif

#ifdef OUTLINELAYER_DEPTH_OCCLUSION
    if (outlineMask > 0.0) {
        // sample depth texture for depth-based occlusion
#if defined(OUTLINELAYER_SAMPLING_TRIDIRECTIONAL) || defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        float depthTopCenter = texture2D(depthSampler, vUV + vec2(0.0, sampleOffset.y)).r;
        float depthTopRight = texture2D(depthSampler, vUV + sampleOffset).r;

        float depthMiddleCenter = texture2D(depthSampler, vUV).r;
        float depthMiddleRight = texture2D(depthSampler, vUV + vec2(sampleOffset.x, 0.0)).r;
#endif
#if defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        float depthTopLeft = texture2D(depthSampler, vUV + vec2(-sampleOffset.x, sampleOffset.y)).r;

        float depthMiddleLeft = texture2D(depthSampler, vUV + vec2(-sampleOffset.x, 0.0)).r;

        float depthBottomRight = texture2D(depthSampler, vUV + vec2(sampleOffset.x, -sampleOffset.y)).r;
        float depthBottomCenter = texture2D(depthSampler, vUV + vec2(0.0, -sampleOffset.y)).r;
        float depthBottomLeft = texture2D(depthSampler, vUV + vec2(-sampleOffset.x, -sampleOffset.y)).r;
#endif

        // compute occlusion factor based on depth differences
#if defined(OUTLINELAYER_SAMPLING_TRIDIRECTIONAL) || defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        float occlusionTopCenter = step(occlusionThreshold, abs(maskTopCenter.g - depthTopCenter));
        float occlusionTopRight = step(occlusionThreshold, abs(maskTopRight.g - depthTopRight));

        float occlusionMiddleCenter = step(occlusionThreshold, abs(maskMiddleCenter.g - depthMiddleCenter));
        float occlusionMiddleRight = step(occlusionThreshold, abs(maskMiddleRight.g - depthMiddleRight));
#endif
#if defined(OUTLINELAYER_SAMPLING_OCTADIRECTIONAL)
        float occlusionTopLeft = step(occlusionThreshold, abs(maskTopLeft.g - depthTopLeft));

        float occlusionMiddleLeft = step(occlusionThreshold, abs(maskMiddleLeft.g - depthMiddleLeft));

        float occlusionBottomRight = step(occlusionThreshold, abs(maskBottomRight.g - depthBottomRight));
        float occlusionBottomCenter = step(occlusionThreshold, abs(maskBottomCenter.g - depthBottomCenter));
        float occlusionBottomLeft = step(occlusionThreshold, abs(maskBottomLeft.g - depthBottomLeft));
#endif

        float occlusionFactor = occlusionMiddleCenter;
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

        finalOutlineMask *= 1.0 - occlusionStrength * occlusionFactor;
    }
#endif
#endif

#ifdef OUTLINELAYER_COLORS
    // Only pixels that show their color look it up: the mask pass stores the color index in the blue channel, as
    // colorIndex / (OUTLINELAYER_MAX_COLORS - 1)
    vec3 outlineColor = outlineColors[0].rgb;
    if (finalOutlineMask > 0.0 || outlineColorEveryPixel > 0.0) {
        float colorIndex = floor(outlineColorChannel(colorUV) * float(OUTLINELAYER_MAX_COLORS - 1) + 0.5);
        for (int i = 1; i < OUTLINELAYER_MAX_COLORS; ++i) {
            if (float(i) == colorIndex) {
                outlineColor = outlineColors[i].rgb;
            }
        }
    }
#endif

    gl_FragColor = vec4(outlineColor, finalOutlineMask);

#define CUSTOM_FRAGMENT_MAIN_END
}
