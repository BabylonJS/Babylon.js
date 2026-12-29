import { describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { type IIESTextureData, LoadIESData, _LoadIESDataAtSize } from "core/Lights/IES/iesLoader";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { _IESTextureLoader } from "core/Materials/Textures/Loaders/iesTextureLoader";
import { FromHalfFloat } from "core/Misc/halfFloat";

function createIesData(version: string, secondAdditionalDataValue: string): Uint8Array {
    const source = `${version}
[TEST] Candela normalization regression
TILT=NONE
1 1000 2.5 4 1 1 2 0 0 0
0.75 ${secondAdditionalDataValue} 10
0 60 120 180
0
1 2 4 8`;

    return new TextEncoder().encode(source);
}

describe("LoadIESData", () => {
    it("normalizes a nontrivial legacy candela distribution linearly", () => {
        const textureData = LoadIESData(createIesData("IESNA91", "0.5"));

        expect([textureData.data[0], textureData.data[60], textureData.data[120]]).toEqual([0.125, 0.25, 0.5]);
    });

    it("does not change texture data based on the LM-63-2019 file generation type", () => {
        const computerSimulation = LoadIESData(createIesData("IES:LM-63-2019", "1.00010"));
        const accreditedLabInterpolatedAndScaled = LoadIESData(createIesData("IES:LM-63-2019", "1.11100"));

        expect(computerSimulation.data).toEqual(accreditedLabInterpolatedAndScaled.data);
    });
});

/**
 * Writes a type C IES file.
 * @param verticalAngles the vertical angles
 * @param horizontalAngles the horizontal angles
 * @param candela for each horizontal angle, the candela value at each vertical angle
 * @returns the file
 */
function createTypeCIesData(verticalAngles: number[], horizontalAngles: number[], candela: number[][]): Uint8Array {
    const source = `IES:LM-63-2002
[TEST] Horizontal angles
TILT=NONE
1 1000 1 ${verticalAngles.length} ${horizontalAngles.length} 1 1 0 0 0
1 1 10
${verticalAngles.join(" ")}
${horizontalAngles.join(" ")}
${candela.map((plane) => plane.join(" ")).join("\n")}`;
    return new TextEncoder().encode(source);
}

/**
 * Interpolates linearly between measured values, as a function of the horizontal angle.
 * @param angles the measured angles, in increasing order
 * @param values the value at each of them
 * @param angle the angle to interpolate at, within the measured range
 * @returns the interpolated value
 */
function piecewiseLinear(angles: number[], values: number[], angle: number): number {
    let index = 0;
    while (index < angles.length - 2 && angle > angles[index + 1]) {
        index++;
    }
    const t = (angle - angles[index]) / (angles[index + 1] - angles[index]);
    return values[index] + (values[index + 1] - values[index]) * t;
}

/**
 * Finds the row of a profile that differs most, at the vertical angle of a column, from an expected function of the horizontal
 * angle at the center of the row.
 * @param textureData the profile, 181 by 360
 * @param column the column to check
 * @param expected the expected value at a horizontal angle in degrees
 * @returns the largest difference, and the horizontal angle of its row
 */
function largestRowError(textureData: IIESTextureData, column: number, expected: (horizontalAngle: number) => number): { error: number; horizontalAngle: number } {
    let largest = { error: 0, horizontalAngle: 0 };
    for (let row = 0; row < 360; row++) {
        const horizontalAngle = row + 0.5;
        const error = Math.abs(textureData.data[row * 181 + column] - expected(horizontalAngle));
        if (!(error <= largest.error)) {
            largest = { error, horizontalAngle };
        }
    }
    return largest;
}

describe("LoadIESData horizontal angles", () => {
    // Each case keeps the candela value the same at every vertical angle of a horizontal angle, from 0 to 90 degrees.
    const verticalAngles = [0, 90];
    const constantPlanes = (values: number[]) => values.map((value) => [value, value]);

    it("keeps a profile that is the same at every horizontal angle one row high, and dark past the measured vertical angles", () => {
        const textureData = LoadIESData(
            createTypeCIesData(
                [0, 45, 90],
                [0, 90, 180],
                [0, 90, 180].map(() => [4, 2, 1])
            )
        );

        expect(textureData.width).toBe(181);
        expect(textureData.height).toBe(1);
        expect(textureData.data.length).toBe(181);
        expect([textureData.data[0], textureData.data[45], textureData.data[90]]).toEqual([1, 0.5, 0.25]);
        // A downlight emits nothing above the horizon; extrapolating the last measured interval would give negative values.
        expect(Array.from(textureData.data.subarray(91))).toEqual(new Array(90).fill(0));
    });

    it("mirrors a profile measured from 0 to 90 degrees into each quadrant", () => {
        const textureData = LoadIESData(createTypeCIesData(verticalAngles, [0, 45, 90], constantPlanes([1, 0.75, 0.25])));

        expect([textureData.width, textureData.height, textureData.data.length]).toEqual([181, 360, 181 * 360]);
        expect(
            largestRowError(textureData, 45, (angle) => {
                const folded = angle % 180 > 90 ? 180 - (angle % 180) : angle % 180;
                return piecewiseLinear([0, 45, 90], [1, 0.75, 0.25], folded);
            }).error
        ).toBeLessThan(1e-5);
        expect(textureData.data[120], "no light past the measured vertical angles").toBe(0);
    });

    it("mirrors a profile measured from 0 to 180 degrees about the 0-180 plane", () => {
        const textureData = LoadIESData(createTypeCIesData(verticalAngles, [0, 90, 180], constantPlanes([1, 0.6, 0.2])));

        expect([textureData.width, textureData.height, textureData.data.length]).toEqual([181, 360, 181 * 360]);
        expect(largestRowError(textureData, 45, (angle) => piecewiseLinear([0, 90, 180], [1, 0.6, 0.2], angle > 180 ? 360 - angle : angle)).error).toBeLessThan(1e-5);
    });

    it("mirrors a profile measured from 90 to 270 degrees about the 90-270 plane", () => {
        const textureData = LoadIESData(createTypeCIesData(verticalAngles, [90, 180, 270], constantPlanes([1, 0.5, 0.25])));

        expect([textureData.width, textureData.height, textureData.data.length]).toEqual([181, 360, 181 * 360]);
        expect(
            largestRowError(textureData, 45, (angle) => {
                const folded = angle < 90 ? 180 - angle : angle > 270 ? 540 - angle : angle;
                return piecewiseLinear([90, 180, 270], [1, 0.5, 0.25], folded);
            }).error
        ).toBeLessThan(1e-5);
    });

    it("reads a profile measured from 0 to 360 degrees without symmetry", () => {
        const textureData = LoadIESData(createTypeCIesData(verticalAngles, [0, 90, 180, 270, 360], constantPlanes([1, 0.75, 0.5, 0.25, 1])));

        expect([textureData.width, textureData.height, textureData.data.length]).toEqual([181, 360, 181 * 360]);
        expect(largestRowError(textureData, 45, (angle) => piecewiseLinear([0, 90, 180, 270, 360], [1, 0.75, 0.5, 0.25, 1], angle)).error).toBeLessThan(1e-5);
    });

    it("closes a profile without symmetry that stops short of 360 degrees on its first horizontal angle", () => {
        const textureData = LoadIESData(createTypeCIesData(verticalAngles, [0, 120, 240], constantPlanes([1, 0.5, 0.25])));

        expect([textureData.width, textureData.height, textureData.data.length]).toEqual([181, 360, 181 * 360]);
        expect(largestRowError(textureData, 45, (angle) => piecewiseLinear([0, 120, 240, 360], [1, 0.5, 0.25, 1], angle)).error).toBeLessThan(1e-5);
    });

    it("interpolates the vertical and horizontal angles together", () => {
        // Two horizontal angles a quadrant apart, each with its own vertical distribution.
        const textureData = LoadIESData(
            createTypeCIesData(
                [0, 90, 180],
                [0, 90],
                [
                    [8, 4, 0],
                    [0, 4, 8],
                ]
            )
        );

        // At a horizontal angle h and a vertical angle v, the four measured values blend bilinearly.
        const expected = (h: number, v: number) => {
            const plane0 = piecewiseLinear([0, 90, 180], [1, 0.5, 0], v);
            const plane90 = piecewiseLinear([0, 90, 180], [0, 0.5, 1], v);
            return plane0 + ((plane90 - plane0) * h) / 90;
        };
        for (const [row, column] of [
            [0, 0],
            [30, 30],
            [60, 150],
            [89, 179],
            [120, 45],
            [200, 100],
            [300, 10],
        ]) {
            const folded = (row + 0.5) % 180 > 90 ? 180 - ((row + 0.5) % 180) : (row + 0.5) % 180;
            expect(textureData.data[row * 181 + column], `row ${row}, column ${column}`).toBeCloseTo(expected(folded, column), 5);
        }
    });

    it("skips the tilt data of TILT=INCLUDE and reads numbers broken across lines and separated by tabs", () => {
        const source = [
            "IESNA:LM-63-2002",
            "[TEST] Tilt and layout",
            "TILT=INCLUDE",
            "1",
            "3",
            "0 45",
            "90",
            "1.0\t0.9 0.8",
            "1 1000 1 3 2",
            "1 1 0 0 0",
            "1\t1 10",
            "0 45 90",
            "0\t90",
            "4 2",
            "1",
            "2 1 0.5",
        ].join("\r\n");

        const textureData = LoadIESData(new TextEncoder().encode(source));

        expect(textureData.height).toBe(360);
        // The horizontal angle 0 has 4, 2 and 1 candela at the vertical angles 0, 45 and 90, the horizontal angle 90 half as much.
        const plane0 = [1, 0.5, 0.25];
        const plane90 = [0.5, 0.25, 0.125];
        for (const [index, column] of [0, 45, 90].entries()) {
            expect(textureData.data[column], `horizontal angle 0.5, vertical angle ${column}`).toBeCloseTo(plane0[index] + ((plane90[index] - plane0[index]) * 0.5) / 90, 5);
            expect(textureData.data[89 * 181 + column], `horizontal angle 89.5, vertical angle ${column}`).toBeCloseTo(
                plane0[index] + ((plane90[index] - plane0[index]) * 89.5) / 90,
                5
            );
        }
    });
});

describe("_IESTextureLoader", () => {
    // Relative intensities of 1, 0.6, 0.1 and 0.3 at the horizontal angles 0, 90, 180 and 270.
    const asymmetricProfile = () =>
        createTypeCIesData(
            [0, 90],
            [0, 90, 180, 270, 360],
            [
                [10, 10],
                [6, 6],
                [1, 1],
                [3, 3],
                [10, 10],
            ]
        );

    /**
     * Loads a profile through the texture loader with a mock engine, which allocates the texture at the size the loader asks
     * for, or at a power-of-2 size when it needs one, before the upload.
     * @param bytes the IES file
     * @param invertY the invertY of the texture
     * @param powerOf2Size the size the engine resizes the texture to, if it needs power-of-2 textures
     * @param engineKind the kind of engine: WebGL2 by default, or WebGL1, with or without linear filtering of half floats
     * @returns the texture, the size asked for, the upload calls and whether the load failed
     */
    function load(bytes: Uint8Array, invertY: boolean, powerOf2Size?: [number, number], engineKind: "webgl2" | "webgl1" | "webgl1-nohalffloatlinear" = "webgl2") {
        const upload = vi.fn();
        let invertYAtUpload: boolean | undefined;
        upload.mockImplementation((uploaded: InternalTexture) => (invertYAtUpload = uploaded.invertY));
        const engine = {
            _uploadDataToTextureDirectly: upload,
            isWebGPU: false,
            version: engineKind === "webgl2" ? 2 : 1,
            getCaps: () => ({ textureHalfFloatLinearFiltering: engineKind !== "webgl1-nohalffloatlinear" }),
        };
        const texture = { useMipMaps: false, invertY, getEngine: () => engine } as unknown as InternalTexture;
        let size: number[] = [];
        let failed = false;

        new _IESTextureLoader().loadData(bytes, texture, (width, height, _loadMipmap, _isCompressed, done, loadFailed) => {
            size = [width, height];
            failed = !!loadFailed;
            if (!loadFailed) {
                [texture.width, texture.height] = powerOf2Size ?? [width, height];
                done();
            }
        });

        return { texture, size, upload, failed, invertYAtUpload };
    }

    it("uploads the profile at its own size, as half floats that every device can filter, whatever the texture's invertY", () => {
        // invertY is true by default for a texture, and flips the rows on upload, which would swap 90 and 270 degrees
        const { texture, size, upload, invertYAtUpload } = load(asymmetricProfile(), true);

        // A width that is a multiple of 4 keeps the rows of bytes and half floats a multiple of 4 bytes, the row alignment
        // WebGL reads by default.
        expect(size).toEqual([184, 360]);
        expect(texture.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
        expect(texture.format).toBe(Constants.TEXTUREFORMAT_R);
        // The upload doesn't flip the rows, but the texture keeps its invertY, which the texture cache matches it by.
        expect(invertYAtUpload).toBe(false);
        // The engine binds the profile without anisotropic filtering, which would blur its poles on WebGL1
        expect(texture._disableAnisotropicFiltering).toBe(true);
        expect(texture.invertY).toBe(true);
        expect(upload).toHaveBeenCalledTimes(1);
        const [, data, , , , useTextureWidthAndHeight] = upload.mock.calls[0] as [InternalTexture, Uint16Array, number, number, number | undefined, boolean];
        // Rounding each dimension to a power of 2 would upload 256 by 512 texels from the 184 by 360 profile.
        expect(useTextureWidthAndHeight).toBe(true);
        expect(data).toBeInstanceOf(Uint16Array);
        expect(data.length).toBe(184 * 360);
        const expected = _LoadIESDataAtSize(asymmetricProfile(), 184).data;
        for (const index of [0, 45, 184 * 90 + 45, 184 * 180 + 45, 184 * 270 + 45]) {
            expect(FromHalfFloat(data[index]), `texel ${index}`).toBeCloseTo(expected[index], 3);
        }
    });

    it("builds the profile at the size of an engine that needs power-of-2 textures", () => {
        const { upload } = load(asymmetricProfile(), false, [128, 256]);

        const [, data] = upload.mock.calls[0] as [InternalTexture, Uint16Array];
        expect(data.length).toBe(128 * 256);
        // The rows are still the horizontal angles at their centers: 1, 0.6, 0.1 and 0.3 at the rows around 0, 90, 180 and 270.
        for (const [row, angle] of [
            [0, 0],
            [64, 90],
            [128, 180],
            [192, 270],
        ]) {
            const horizontalAngle = ((row + 0.5) * 360) / 256;
            const expected = [1, 0.6, 0.1, 0.3, 1];
            const segment = Math.floor(horizontalAngle / 90);
            const value = expected[segment] + ((expected[segment + 1] - expected[segment]) * (horizontalAngle - segment * 90)) / 90;
            // Column 32 is the vertical angle 45.4, within the measured 0 to 90
            expect(FromHalfFloat(data[row * 128 + 32]), `horizontal angle ${angle}`).toBeCloseTo(value, 3);
        }
    });

    it("uploads luminance on WebGL1, which has no red format: half floats where it filters them, and bytes otherwise", () => {
        for (const [engineKind, type, arrayType] of [
            ["webgl1", Constants.TEXTURETYPE_HALF_FLOAT, Uint16Array],
            ["webgl1-nohalffloatlinear", Constants.TEXTURETYPE_UNSIGNED_BYTE, Uint8Array],
        ] as const) {
            // WebGL1 needs power-of-2 textures
            const { texture, upload } = load(asymmetricProfile(), true, [256, 512], engineKind);

            expect(texture.format, engineKind).toBe(Constants.TEXTUREFORMAT_LUMINANCE);
            expect(texture.type, engineKind).toBe(type);
            const [, data] = upload.mock.calls[0] as [InternalTexture, Uint16Array | Uint8Array];
            expect(data, engineKind).toBeInstanceOf(arrayType);
            expect(data.length, engineKind).toBe(256 * 512);
            // The first texel is the horizontal angle 0.35 at the vertical angle 0: 1, or 255 as a byte
            const first = arrayType === Uint16Array ? FromHalfFloat(data[0]) : data[0] / 255;
            expect(first, engineKind).toBeCloseTo(1, 2);
        }
    });

    it("fails the load of a truncated file instead of uploading a profile", () => {
        const truncated = new TextDecoder().decode(asymmetricProfile()).replace(/\s*10 10\s*$/, "");

        const { failed, upload } = load(new TextEncoder().encode(truncated), false);

        expect(failed).toBe(true);
        expect(upload).not.toHaveBeenCalled();
    });
});

describe("LoadIESData validation", () => {
    it("rejects a file that ends inside its candela values", () => {
        // Three of the four candela values
        expect(() => LoadIESData(createTypeCIesData([0, 30, 60, 90], [0], [[4, 3, 2]]))).toThrow(/candela/);
    });

    it("rejects a file that ends before a whole horizontal angle's candela values", () => {
        expect(() => LoadIESData(createTypeCIesData([0, 90], [0, 90], [[4, 2]]))).toThrow(/candela/);
    });

    it("rejects a file whose numbers are not numbers", () => {
        expect(() => LoadIESData(createTypeCIesData([0, 90], [0], [[4, NaN]]))).toThrow(/candela/);
    });

    it("rejects a number followed by other characters", () => {
        const source = new TextDecoder().decode(createTypeCIesData([0, 90], [0], [[4, 2]])).replace(/2$/, "2oops");

        expect(() => LoadIESData(new TextEncoder().encode(source))).toThrow(/"2oops"/);
    });

    it("rejects a number too large to represent", () => {
        const source = new TextDecoder().decode(createTypeCIesData([0, 90], [0], [[4, 2]])).replace(/2$/, "1e309");

        expect(() => LoadIESData(new TextEncoder().encode(source))).toThrow(/"1e309"/);
    });

    it("rejects a long malformed number without backtracking over its digits", () => {
        const token = "1".repeat(20000) + "x";
        const source = new TextDecoder().decode(createTypeCIesData([0, 90], [0], [[4, 2]])).replace(/2$/, token);

        const start = performance.now();
        expect(() => LoadIESData(new TextEncoder().encode(source))).toThrow(/is not a number/);
        expect(performance.now() - start).toBeLessThan(250);
    });

    it("reads numbers separated by commas as it reads numbers separated by whitespace", () => {
        const spaced = createTypeCIesData([0, 30, 90], [0], [[4, 3, 2]]);
        const source = new TextDecoder()
            .decode(spaced)
            .replace(/4 3 2$/, "4, 3,2")
            .replace(/0 30 90/, "0,30, 90");

        expect(Array.from(LoadIESData(new TextEncoder().encode(source)).data)).toEqual(Array.from(LoadIESData(spaced).data));
    });

    it("reads every form of decimal number", () => {
        const source = new TextDecoder().decode(createTypeCIesData([0, 90], [0], [[4, 2]])).replace(/4 2$/, "+4.0E0 .2e+1");

        expect(Array.from(LoadIESData(new TextEncoder().encode(source)).data.subarray(0, 1))).toEqual([1]);
    });
});

describe("Anisotropic filtering of textures that disable it", () => {
    it("binds them with an anisotropic filtering level of 1, whatever the level of the texture that wraps them", () => {
        const engine = new NullEngine();
        const maxAnisotropy = { TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe };
        Object.assign(engine.getCaps(), { textureAnisotropicFilterExtension: maxAnisotropy, maxAnisotropy: 16 });
        const setParameter = vi.spyOn(engine as unknown as { _setTextureParameterFloat: () => void }, "_setTextureParameterFloat").mockImplementation(() => {});
        const bind = (disable: boolean) => {
            const texture = {
                samplingMode: Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
                _cachedAnisotropicFilteringLevel: null,
                _disableAnisotropicFiltering: disable,
            } as unknown as InternalTexture;
            // Twice, as each draw that uses the texture binds it
            engine._setAnisotropicLevel(0x0de1, texture, 4);
            engine._setAnisotropicLevel(0x0de1, texture, 4);
            return texture._cachedAnisotropicFilteringLevel;
        };

        expect(bind(false)).toBe(4);
        expect(bind(true)).toBe(1);
        // Once for each texture: the cached level skips the second binding's call
        expect(setParameter.mock.calls.map((call) => (call as unknown[])[2])).toEqual([4, 1]);
        engine.dispose();
    });
});
