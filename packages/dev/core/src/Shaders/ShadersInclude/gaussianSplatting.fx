#if !defined(WEBGL2) && !defined(WEBGPU) && !defined(NATIVE)
mat3 transpose(mat3 matrix) {
    return mat3(matrix[0][0], matrix[1][0], matrix[2][0],
        matrix[0][1], matrix[1][1], matrix[2][1],
        matrix[0][2], matrix[1][2], matrix[2][2]);
}
#endif

vec2 getDataUV(float index, vec2 textureSize) {
    float y = floor(index / textureSize.x);
    float x = index - y * textureSize.x;
    return vec2((x + 0.5) / textureSize.x, (y + 0.5) / textureSize.y);
}

#if SH_DEGREE > 0 || IS_COMPOUND
ivec2 getDataUVint(float index, vec2 textureSize) {
    float y = floor(index / textureSize.x);
    float x = index - y * textureSize.x;
    return ivec2(uint(x + 0.5), uint(y + 0.5));
}
#endif

struct Splat {
    vec4 center;
    vec4 color;
    vec4 covA;
    vec4 covB;
#if SH_DEGREE > 0
    uvec4 sh0; // 4 * 32bits uint
#endif
#if SH_DEGREE > 1
    uvec4 sh1;
#endif
#if SH_DEGREE > 2
    uvec4 sh2;
#endif
#if SH_DEGREE > 3
    uvec4 sh3;
    uvec4 sh4;
#endif
#if IS_COMPOUND
    uint partIndex;
#endif
#if defined(IS_FOR_VOXELIZATION)
    vec4 rotationA;
    vec4 rotationB;
    vec4 rotationScale;
#endif
#ifdef USE_SOG
    float splatIndex;
#endif
};

float getSplatIndex(int localIndex)
{
    float splatIndex;
    switch (localIndex)
    {
        case 0: splatIndex = splatIndex0.x; break;
        case 1: splatIndex = splatIndex0.y; break;
        case 2: splatIndex = splatIndex0.z; break;
        case 3: splatIndex = splatIndex0.w; break;

        case 4: splatIndex = splatIndex1.x; break;
        case 5: splatIndex = splatIndex1.y; break;
        case 6: splatIndex = splatIndex1.z; break;
        case 7: splatIndex = splatIndex1.w; break;

        case 8: splatIndex = splatIndex2.x; break;
        case 9: splatIndex = splatIndex2.y; break;
        case 10: splatIndex = splatIndex2.z; break;
        case 11: splatIndex = splatIndex2.w; break;

        case 12: splatIndex = splatIndex3.x; break;
        case 13: splatIndex = splatIndex3.y; break;
        case 14: splatIndex = splatIndex3.z; break;
        case 15: splatIndex = splatIndex3.w; break;
    }
    return splatIndex;
}

Splat readSplat(float splatIndex)
{
    Splat splat;
    vec2 splatUV = getDataUV(splatIndex, dataTextureSize);
#ifdef USE_SOG
    // --- SOG raw-texture path. All samplers are RGBA8 normalized with nearest filtering.
    ivec2 sogUVi = ivec2(int(splatUV.x * dataTextureSize.x), int(splatUV.y * dataTextureSize.y));
    // Padded draw slots point past the texture: out-of-bounds fetches are undefined (real texels on some GPUs), so clamp and hide them.
    ivec2 sogSize = textureSize(centersTexture, 0);
    bool sogOutOfBounds = sogUVi.x >= sogSize.x || sogUVi.y >= sogSize.y;
    sogUVi = min(sogUVi, sogSize - ivec2(1));
    vec4 mL = texelFetch(centersTexture, sogUVi, 0);          // means_l
    vec4 mU = texelFetch(covariancesATexture, sogUVi, 0);     // means_u
    vec4 sRaw = texelFetch(covariancesBTexture, sogUVi, 0);   // scales (3 bytes valid)
    vec4 qRaw = texelFetch(sogQuatsTexture, sogUVi, 0);       // quaternion 3+mode
    vec4 c0 = texelFetch(colorsTexture, sogUVi, 0);           // sh0

    // Reconstruct position: q = (u<<8)|l; n = lerp(min,max,q/65535); pos = sign(n)*(exp(|n|)-1)
    vec3 q16 = (mU.xyz * 256.0 + mL.xyz) * (255.0 / 65535.0);
    vec3 nPos = mix(sogMeansMin, sogMeansMax, q16);
    vec3 center = sign(nPos) * (exp(abs(nPos)) - vec3(1.0));
    splat.center = vec4(center, 1.0);

    // Reconstruct scale (v1: lerp+exp ; v2: codebook lookup)
#ifdef USE_SOG_V2
    // codebook layout: [scales 0..255 | sh0 256..511 | shN 512..767], width=768
    vec3 sIdx = floor(sRaw.xyz * 255.0 + 0.5);
    vec3 splatScale;
    splatScale.x = exp(texelFetch(sogCodebookTexture, ivec2(int(sIdx.x), 0), 0).r);
    splatScale.y = exp(texelFetch(sogCodebookTexture, ivec2(int(sIdx.y), 0), 0).r);
    splatScale.z = exp(texelFetch(sogCodebookTexture, ivec2(int(sIdx.z), 0), 0).r);
#else
    vec3 splatScale = exp(mix(sogScalesMin, sogScalesMax, sRaw.xyz));
#endif

    vec4 quat;
#ifdef USE_SOG_V3
    // v3: 24-bit exponential map in RGB (alpha ignored), quaternion ordered (w,x,y,z)
    vec3 qp = (floor(qRaw.xyz * 255.0 + 0.5) - vec3(128.0)) / 127.0;
    float qr = length(qp);
    float qTheta = 1.5707963267948966 * qr;
    float qk = qr > 0.0 ? sin(qTheta) / qr : 0.0;
    quat = vec4(cos(qTheta), qp * qk);
#else
    // v1/v2: largest-omitted, mode in alpha as 252+omitted-index
    const float invSqrt2 = 0.70710678118;
    vec3 qabc = (qRaw.xyz - vec3(0.5)) * 2.0 * invSqrt2;
    int qMode = int(qRaw.w * 255.0 + 0.5) - 252;
    float qd = sqrt(max(0.0, 1.0 - dot(qabc, qabc)));
    if (qMode == 0)      quat = vec4(qd, qabc.x, qabc.y, qabc.z);
    else if (qMode == 1) quat = vec4(qabc.x, qd, qabc.y, qabc.z);
    else if (qMode == 2) quat = vec4(qabc.x, qabc.y, qd, qabc.z);
    else                 quat = vec4(qabc.x, qabc.y, qabc.z, qd);
#endif

    // Build rotation matrix from quaternion (w,x,y,z)
    float qw = quat.x, qx = quat.y, qy = quat.z, qz = quat.w;
    mat3 R = mat3(
        1.0 - 2.0*(qy*qy + qz*qz), 2.0*(qx*qy + qw*qz),       2.0*(qx*qz - qw*qy),
        2.0*(qx*qy - qw*qz),       1.0 - 2.0*(qx*qx + qz*qz), 2.0*(qy*qz + qw*qx),
        2.0*(qx*qz + qw*qy),       2.0*(qy*qz - qw*qx),       1.0 - 2.0*(qx*qx + qy*qy)
    );

    // Covariance = R * diag(2s)^2 * R^T to match the CPU path (which scales by 2x before squaring).
    mat3 S2 = mat3(4.0*splatScale.x*splatScale.x, 0.0, 0.0,
                   0.0, 4.0*splatScale.y*splatScale.y, 0.0,
                   0.0, 0.0, 4.0*splatScale.z*splatScale.z);
    mat3 Sigma = R * S2 * transpose(R);
    splat.covA = vec4(Sigma[0][0], Sigma[0][1], Sigma[0][2], Sigma[1][1]);
    splat.covB = vec4(Sigma[1][2], Sigma[2][2], 0.0, 0.0);

    // Color (sh0): RGB -> 0.5 + c*SH_C0 ; alpha -> sigmoid(c) (v1) or codebook[a] (v2)
    const float SH_C0 = 0.28209479177387814;
#ifdef USE_SOG_V2
    vec3 c3;
    c3.x = texelFetch(sogCodebookTexture, ivec2(256 + int(c0.x * 255.0 + 0.5), 0), 0).r;
    c3.y = texelFetch(sogCodebookTexture, ivec2(256 + int(c0.y * 255.0 + 0.5), 0), 0).r;
    c3.z = texelFetch(sogCodebookTexture, ivec2(256 + int(c0.z * 255.0 + 0.5), 0), 0).r;
    vec3 colRgb = vec3(0.5) + c3 * SH_C0;
#ifdef USE_SOG_V3
    // v3 opacity is (a/204)^2 and can reach 1.5625: keep it unclamped, the final blend alpha is clamped in the fragment shader
    float colA = (c0.w * 255.0 / 204.0) * (c0.w * 255.0 / 204.0);
#else
    float colA = c0.w; // already 0..1
#endif
#else
    vec4 cLerp = mix(sogSh0Min, sogSh0Max, c0);
    vec3 colRgb = vec3(0.5) + cLerp.xyz * SH_C0;
    float colA = 1.0 / (1.0 + exp(-cLerp.w));
#endif
    splat.color = vec4(colRgb, sogOutOfBounds ? 0.0 : colA);
    splat.splatIndex = splatIndex;
#else
    splat.center = texture2D(centersTexture, splatUV);
    splat.color = texture2D(colorsTexture, splatUV);
#if !defined(IS_FOR_VOXELIZATION)
    splat.covA = texture2D(covariancesATexture, splatUV) * splat.center.w;
    splat.covB = texture2D(covariancesBTexture, splatUV) * splat.center.w;
#endif
#endif

#if SH_DEGREE > 0 || IS_COMPOUND
    ivec2 splatUVint = getDataUVint(splatIndex, dataTextureSize);
#endif
#if SH_DEGREE > 0 && !defined(USE_SOG)
    splat.sh0 = texelFetch(shTexture0, splatUVint, 0);
#endif
#if SH_DEGREE > 1 && !defined(USE_SOG)
    splat.sh1 = texelFetch(shTexture1, splatUVint, 0);
#endif
#if SH_DEGREE > 2 && !defined(USE_SOG)
    splat.sh2 = texelFetch(shTexture2, splatUVint, 0);
#endif
#if SH_DEGREE > 3 && !defined(USE_SOG)
    splat.sh3 = texelFetch(shTexture3, splatUVint, 0);
    splat.sh4 = texelFetch(shTexture4, splatUVint, 0);
#endif
#if IS_COMPOUND
    splat.partIndex = uint(texture2D(partIndicesTexture, splatUV).r * 255.0 + 0.5);
#endif
#if defined(IS_FOR_VOXELIZATION)
    splat.rotationA = texture2D(rotationsATexture, splatUV);
    splat.rotationB = texture2D(rotationsBTexture, splatUV);
    splat.rotationScale = texture2D(rotationScaleTexture, splatUV);
#endif
    return splat;
}
    
#if defined(WEBGL2) || defined(WEBGPU) || defined(NATIVE)
// no SH for GS and WebGL1
// dir = normalized(splat pos - cam pos)
vec3 computeColorFromSHDegree(vec3 dir, const vec3 sh[25], float _so1, float _so2, float _so3, float _so4)
{
    const float SH_C0 = 0.28209479;
    const float SH_C1 = 0.48860251;
    float SH_C2[5];
    SH_C2[0] = 1.092548430;
    SH_C2[1] = -1.09254843;
    SH_C2[2] = 0.315391565;
    SH_C2[3] = -1.09254843;
    SH_C2[4] = 0.546274215;

    float SH_C3[7];
    SH_C3[0] = -0.59004358;
    SH_C3[1] = 2.890611442;
    SH_C3[2] = -0.45704579;
    SH_C3[3] = 0.373176332;
    SH_C3[4] = -0.45704579;
    SH_C3[5] = 1.445305721;
    SH_C3[6] = -0.59004358;

    float SH_C4[9];
    SH_C4[0] =  2.5033429418;
    SH_C4[1] = -1.7701307698;
    SH_C4[2] =  0.9461746958;
    SH_C4[3] = -0.6690465436;
    SH_C4[4] =  0.1057855469;
    SH_C4[5] = -0.6690465436;
    SH_C4[6] =  0.4730873479;
    SH_C4[7] = -1.7701307698;
    SH_C4[8] =  0.6258357354;

	vec3 result = /*SH_C0 * */sh[0];

#if SH_DEGREE > 0
    float x = dir.x;
    float y = dir.y;
    float z = dir.z;
    result += _so1 * (- SH_C1 * y * sh[1] + SH_C1 * z * sh[2] - SH_C1 * x * sh[3]);

#if SH_DEGREE > 1
    float xx = x * x, yy = y * y, zz = z * z;
    float xy = x * y, yz = y * z, xz = x * z;
    result += _so2 * (
        SH_C2[0] * xy * sh[4] +
        SH_C2[1] * yz * sh[5] +
        SH_C2[2] * (2.0 * zz - xx - yy) * sh[6] +
        SH_C2[3] * xz * sh[7] +
        SH_C2[4] * (xx - yy) * sh[8]);

#if SH_DEGREE > 2
    result += _so3 * (
        SH_C3[0] * y * (3.0 * xx - yy) * sh[9] +
        SH_C3[1] * xy * z * sh[10] +
        SH_C3[2] * y * (4.0 * zz - xx - yy) * sh[11] +
        SH_C3[3] * z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * sh[12] +
        SH_C3[4] * x * (4.0 * zz - xx - yy) * sh[13] +
        SH_C3[5] * z * (xx - yy) * sh[14] +
        SH_C3[6] * x * (xx - 3.0 * yy) * sh[15]);

#if SH_DEGREE > 3
    result += _so4 * (
        SH_C4[0] * x * y * (xx - yy) * sh[16] +
        SH_C4[1] * y * z * (3.0 * xx - yy) * sh[17] +
        SH_C4[2] * x * y * (7.0 * zz - 1.0) * sh[18] +
        SH_C4[3] * y * z * (7.0 * zz - 3.0) * sh[19] +
        SH_C4[4] * (zz * (35.0 * zz - 30.0) + 3.0) * sh[20] +
        SH_C4[5] * x * z * (7.0 * zz - 3.0) * sh[21] +
        SH_C4[6] * (xx - yy) * (7.0 * zz - 1.0) * sh[22] +
        SH_C4[7] * x * z * (xx - 3.0 * yy) * sh[23] +
        SH_C4[8] * (xx * (xx - 3.0 * yy) - yy * (3.0 * xx - yy)) * sh[24]);
#endif
#endif
#endif
#endif

    return result;
}

vec4 decompose(uint value)
{
    vec4 components = vec4(
                        float((value            ) & 255u),
                        float((value >> uint( 8)) & 255u),
                        float((value >> uint(16)) & 255u),
                        float((value >> uint(24)) & 255u));

    return components * vec4(2./255.) - vec4(1.);
}

#ifdef USE_SOG
vec3 computeSH(Splat splat, vec3 dir)
{
#if SH_DEGREE > 0
    vec3 sh[25];
    sh[0] = vec3(0., 0., 0.);

    // Read the label for this splat from the labels texture (16-bit: r + g<<8, 24-bit in v3: + b<<16).
    ivec2 labelSize = textureSize(sogShNLabelsTexture, 0);
    int idx = int(splat.splatIndex + 0.5);
    int lx = idx - (idx / labelSize.x) * labelSize.x;
    int ly = idx / labelSize.x;
    vec4 labelRaw = texelFetch(sogShNLabelsTexture, ivec2(lx, ly), 0);
    int n = int(labelRaw.r * 255.0 + 0.5) + int(labelRaw.g * 255.0 + 0.5) * 256;
#ifdef USE_SOG_V3
    n += int(labelRaw.b * 255.0 + 0.5) * 65536;
#endif

    int coeffs = int(sogShCoeffCount + 0.5);
    int u = (n - (n / 64) * 64) * coeffs;
    int v = n / 64;

    for (int k = 0; k < 24; k++) {
        if (k >= coeffs) break;
        vec4 centroidRaw = texelFetch(sogShNCentroidsTexture, ivec2(u + k, v), 0);
        vec3 shCoeff;
#ifdef USE_SOG_V2
        int rIdx = int(centroidRaw.r * 255.0 + 0.5);
        int gIdx = int(centroidRaw.g * 255.0 + 0.5);
        int bIdx = int(centroidRaw.b * 255.0 + 0.5);
        shCoeff.r = texelFetch(sogCodebookTexture, ivec2(512 + rIdx, 0), 0).r;
        shCoeff.g = texelFetch(sogCodebookTexture, ivec2(512 + gIdx, 0), 0).r;
        shCoeff.b = texelFetch(sogCodebookTexture, ivec2(512 + bIdx, 0), 0).r;
#else
        shCoeff = mix(vec3(sogShnMin), vec3(sogShnMax), centroidRaw.rgb);
#endif
        sh[k + 1] = shCoeff;
    }

    return computeColorFromSHDegree(dir, sh, 1., 1., 1., 1.);
#else
    return vec3(0., 0., 0.);
#endif
}
#else
vec3 computeSHWeighted(Splat splat, vec3 dir, float _so1, float _so2, float _so3, float _so4)
{
    vec3 sh[25];

    sh[0] = vec3(0.,0.,0.);
#if SH_DEGREE > 0
    vec4 sh00 = decompose(splat.sh0.x);
    vec4 sh01 = decompose(splat.sh0.y);
    vec4 sh02 = decompose(splat.sh0.z);

    sh[1] = vec3(sh00.x, sh00.y, sh00.z);
    sh[2] = vec3(sh00.w, sh01.x, sh01.y);
    sh[3] = vec3(sh01.z, sh01.w, sh02.x);
#endif
#if SH_DEGREE > 1
    vec4 sh03 = decompose(splat.sh0.w);
    vec4 sh04 = decompose(splat.sh1.x);
    vec4 sh05 = decompose(splat.sh1.y);

    sh[4] = vec3(sh02.y, sh02.z, sh02.w);
    sh[5] = vec3(sh03.x, sh03.y, sh03.z);
    sh[6] = vec3(sh03.w, sh04.x, sh04.y);
    sh[7] = vec3(sh04.z, sh04.w, sh05.x);
    sh[8] = vec3(sh05.y, sh05.z, sh05.w);
#endif
#if SH_DEGREE > 2
    vec4 sh06 = decompose(splat.sh1.z);
    vec4 sh07 = decompose(splat.sh1.w);
    vec4 sh08 = decompose(splat.sh2.x);
    vec4 sh09 = decompose(splat.sh2.y);
    vec4 sh10 = decompose(splat.sh2.z);
    vec4 sh11 = decompose(splat.sh2.w);

    sh[9] = vec3(sh06.x, sh06.y, sh06.z);
    sh[10] = vec3(sh06.w, sh07.x, sh07.y);
    sh[11] = vec3(sh07.z, sh07.w, sh08.x);
    sh[12] = vec3(sh08.y, sh08.z, sh08.w);
    sh[13] = vec3(sh09.x, sh09.y, sh09.z);
    sh[14] = vec3(sh09.w, sh10.x, sh10.y);
    sh[15] = vec3(sh10.z, sh10.w, sh11.x);
#endif
#if SH_DEGREE > 3
    // sh[16] R/G/B are in sh11.y/z/w (j=45,46,47 — last 3 bytes of texture2)
    vec4 sh12 = decompose(splat.sh3.x);
    vec4 sh13 = decompose(splat.sh3.y);
    vec4 sh14 = decompose(splat.sh3.z);
    vec4 sh15 = decompose(splat.sh3.w);
    vec4 sh16 = decompose(splat.sh4.x);
    vec4 sh17 = decompose(splat.sh4.y);

    sh[16] = vec3(sh11.y, sh11.z, sh11.w);
    sh[17] = vec3(sh12.x, sh12.y, sh12.z);
    sh[18] = vec3(sh12.w, sh13.x, sh13.y);
    sh[19] = vec3(sh13.z, sh13.w, sh14.x);
    sh[20] = vec3(sh14.y, sh14.z, sh14.w);
    sh[21] = vec3(sh15.x, sh15.y, sh15.z);
    sh[22] = vec3(sh15.w, sh16.x, sh16.y);
    sh[23] = vec3(sh16.z, sh16.w, sh17.x);
    sh[24] = vec3(sh17.y, sh17.z, sh17.w);
#endif
    return computeColorFromSHDegree(dir, sh, _so1, _so2, _so3, _so4);
}

vec3 computeSH(Splat splat, vec3 dir)
{
#if !defined(GS_DBG_ENABLED) || GS_DBG_SH_ORDER1 == 1
    float _w1 = 1.0;
#else
    float _w1 = 0.0;
#endif
#if !defined(GS_DBG_ENABLED) || GS_DBG_SH_ORDER2 == 1
    float _w2 = 1.0;
#else
    float _w2 = 0.0;
#endif
#if !defined(GS_DBG_ENABLED) || GS_DBG_SH_ORDER3 == 1
    float _w3 = 1.0;
#else
    float _w3 = 0.0;
#endif
#if !defined(GS_DBG_ENABLED) || GS_DBG_SH_ORDER4 == 1
    float _w4 = 1.0;
#else
    float _w4 = 0.0;
#endif
    return computeSHWeighted(splat, dir, _w1, _w2, _w3, _w4);
}
#endif
#else
vec3 computeSH(Splat splat, vec3 dir)
{
    return vec3(0.,0.,0.);
}
#endif

#if !defined(IS_FOR_VOXELIZATION)
vec4 gaussianSplatting(vec2 meshPos, vec3 worldPos, vec2 scale, vec3 covA, vec3 covB, mat4 worldMatrix, mat4 viewMatrix, mat4 projectionMatrix)
{
    mat4 modelView = viewMatrix * worldMatrix;
    vec4 camspace = viewMatrix * vec4(worldPos, 1.);
    vec4 pos2d = projectionMatrix * camspace;

    float bounds = 1.2 * pos2d.w;
    if (pos2d.z < -pos2d.w || pos2d.x < -bounds || pos2d.x > bounds
        || pos2d.y < -bounds || pos2d.y > bounds) {
        return vec4(0.0, 0.0, 2.0, 1.0);
    }

    mat3 Vrk = mat3(
        covA.x, covA.y, covA.z, 
        covA.y, covB.x, covB.y,
        covA.z, covB.y, covB.z
    );

    // Detect if projection is orthographic (projectionMatrix[3][3] == 1.0)
    bool isOrtho = abs(projectionMatrix[3][3] - 1.0) < 0.001;
    
    mat3 J;
    if (isOrtho) {
        // Orthographic projection: no perspective division needed
        // Just the focal/scale terms without z-dependence
        J = mat3(
            focal.x, 0., 0., 
            0., focal.y, 0., 
            0., 0., 0.
        );
    } else {
        // Perspective projection: original Jacobian with z-dependence
        J = mat3(
            focal.x / camspace.z, 0., -(focal.x * camspace.x) / (camspace.z * camspace.z), 
            0., focal.y / camspace.z, -(focal.y * camspace.y) / (camspace.z * camspace.z), 
            0., 0., 0.
        );
    }

    mat3 T = transpose(mat3(modelView)) * J;
    mat3 cov2d = transpose(T) * Vrk * T;

#if COMPENSATION
    float c00 = cov2d[0][0];
    float c11 = cov2d[1][1];
    float c01 = cov2d[0][1];
    float detOrig = c00 * c11 - c01 * c01;
#endif

    cov2d[0][0] += kernelSize;
    cov2d[1][1] += kernelSize;

#if COMPENSATION
    vec3 c2d = vec3(cov2d[0][0], c01, cov2d[1][1]);
    float detBlur = c2d.x * c2d.z - c2d.y * c2d.y;
    float compensation = sqrt(max(0., detOrig / detBlur));
    vColor.w *= compensation;
#endif

    float mid = (cov2d[0][0] + cov2d[1][1]) / 2.0;
    float radius = length(vec2((cov2d[0][0] - cov2d[1][1]) / 2.0, cov2d[0][1]));
    float epsilon = 0.0001;
    float lambda1 = mid + radius + epsilon, lambda2 = mid - radius + epsilon;

    if (lambda2 < 0.0)
    {
        return vec4(0.0, 0.0, 2.0, 1.0);
    }

    // Discard splats whose projected footprint is smaller than minPixelSize pixels (0.0 = disabled).
    // l1/l2 are the major/minor axis diameters in pixels (2 * sqrt(2 * lambda)); matches PlayCanvas semantics.
    if (minPixelSize > 0.0) {
        float l1 = 2.0 * min(sqrt(2.0 * lambda1), 1024.0);
        float l2 = 2.0 * min(sqrt(2.0 * lambda2), 1024.0);
        if (max(l1, l2) < minPixelSize) {
            return vec4(0.0, 0.0, 2.0, 1.0);
        }
    }

    // Major axis direction, in the form of the eigenvector that does not cancel out. A circle has no major axis: any direction works.
    vec2 majorDirection = cov2d[0][0] < cov2d[1][1] ? vec2(cov2d[0][1], lambda1 - cov2d[0][0]) : vec2(lambda1 - cov2d[1][1], cov2d[0][1]);
    vec2 diagonalVector = normalize(dot(majorDirection, majorDirection) > 0.0 ? majorDirection : vec2(1.0, 0.0));
    vec2 majorAxis = min(sqrt(2.0 * lambda1), 1024.0) * diagonalVector;
    vec2 minorAxis = min(sqrt(2.0 * lambda2), 1024.0) * vec2(diagonalVector.y, -diagonalVector.x);

#define CUSTOM_GAUSSIAN_SPLAT_PROJECTED_SIZE

    vec2 vCenter = vec2(pos2d);
    
    // For ortho projection, pos2d.w is 1.0
    float scaleFactor = isOrtho ? 1.0 : pos2d.w;
    
    return vec4(
        vCenter 
        + ((meshPos.x * majorAxis
        + meshPos.y * minorAxis) * invViewport * scaleFactor) * scale, pos2d.zw);
}
#endif

#if IS_COMPOUND
mat4 getPartWorld(uint partIndex) {
    return partWorld[partIndex];
}
#endif

#if defined(IS_FOR_VOXELIZATION)
vec4 computeVoxelSplatWorldPos(vec4 rotationA, vec4 rotationB, vec4 rotationScale, vec3 center, mat4 splatWorld, mat4 viewMatrix, mat4 invWorldScale, vec2 quadPos) {
    mat3 splatRotation = mat3(
        vec3(rotationA.x, rotationA.y, rotationA.z),
        vec3(rotationA.w, rotationB.x, rotationB.y),
        vec3(rotationB.z, rotationB.w, rotationScale.x)
    );
    vec3 splatScale = vec3(rotationScale.y, rotationScale.z, rotationScale.w);

    // Find the splat axis with the longest projection length in view-space Z axis, which indicates the axis
    // is the one most aligned with the view direction.
    mat3 rotToView = mat3(viewMatrix) * mat3(invWorldScale) * mat3(splatWorld) * splatRotation;
    vec3 axisLengthInViewZ = abs(vec3(rotToView[0][2], rotToView[1][2], rotToView[2][2]));

    float gaussianSplatCutoffStddev = 1.4142135624 / 2.0; // sqrt(2)/2
    vec3 offsetSplatSpace;
    if (axisLengthInViewZ.x > axisLengthInViewZ.y && axisLengthInViewZ.x > axisLengthInViewZ.z) {
        offsetSplatSpace = vec3(0.0, quadPos.x, quadPos.y) * splatScale * gaussianSplatCutoffStddev;
    } else if (axisLengthInViewZ.y > axisLengthInViewZ.z) {
        offsetSplatSpace = vec3(quadPos.x, 0.0, quadPos.y) * splatScale * gaussianSplatCutoffStddev;
    } else {
        offsetSplatSpace = vec3(quadPos.x, quadPos.y, 0.0) * splatScale * gaussianSplatCutoffStddev;
    }
    vec3 vertexObjectSpace = center + splatRotation * offsetSplatSpace;
    return splatWorld * vec4(vertexObjectSpace, 1.0);
}
#endif
