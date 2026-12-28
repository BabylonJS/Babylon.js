import { Lerp } from "core/Maths/math.scalar.functions";

/** The number of columns of the profile texture: one for each whole degree of vertical angle from 0 to 180. */
const VerticalResolution = 181;

/** The number of rows of the profile texture when the profile changes with the horizontal angle: one for each degree. */
const HorizontalResolution = 360;

/** A decimal number, with an optional sign, fraction and exponent. Each digit run can match in only one way, so a long malformed token fails in linear time. */
const NumberSyntax = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

interface IIESData {
    verticalAngles: number[];
    horizontalAngles: number[];
    /** For each horizontal angle, the candela value at each vertical angle. */
    candelaValues: number[][];
}

/**
 * Reads the angles and candela values of an IES (LM-63) file.
 * @param source the text of the file
 * @returns the angles and candela values
 */
function ParseIESData(source: string): IIESData {
    const lines = source.split("\n");

    // The keywords before the TILT line are metadata.
    const tiltLineIndex = lines.findIndex((line) => line.includes("TILT="));
    if (tiltLineIndex === -1) {
        throw new Error("Invalid IES data: no TILT line");
    }

    // The rest of the file is a list of numbers, separated by whitespace or commas, which the format lets break across lines anywhere.
    const tokens = lines
        .slice(tiltLineIndex + 1)
        .join(" ")
        .split(/[\s,]+/)
        .filter((token) => token !== "");
    let index = 0;
    // Reads the next count numbers, which must be there, each a whole decimal number such as 10, -2.5, .5 or 1.2E+03.
    const read = (count: number, what: string): number[] => {
        if (!Number.isSafeInteger(count) || count < 0 || index + count > tokens.length) {
            throw new Error(`Invalid IES data: the file ends before its ${what}`);
        }
        const numbers = tokens.slice(index, index + count).map((token) => {
            const value = NumberSyntax.test(token) ? Number(token) : NaN;
            // A number too large for a double, such as 1e309, reads as Infinity and would turn the normalized profile into NaN.
            if (!Number.isFinite(value)) {
                throw new Error(`Invalid IES data: "${token}" in its ${what} is not a number`);
            }
            return value;
        });
        index += count;
        return numbers;
    };

    if (lines[tiltLineIndex].includes("INCLUDE")) {
        // The lamp-to-luminaire geometry, then the tilt angles and their candela multipliers, which this profile ignores.
        const [, tiltAngleCount] = read(2, "tilt data");
        read(2 * tiltAngleCount, "tilt data");
    }

    // The number of lamps, the lumens per lamp, the candela multiplier, the numbers of vertical and horizontal angles, the
    // photometric type, the units type and the width, length and height of the luminaire, then the ballast factor, a value
    // that is a ballast-lamp factor only in LM-63-1986/1991, is reserved in 1995/2002 and is file-generation metadata in 2019,
    // and the input watts. The multipliers and factors are global scales that cancel when this relative profile is normalized.
    const header = read(13, "header");
    const verticalAngleCount = header[3];
    const horizontalAngleCount = header[4];
    if (!(verticalAngleCount >= 1 && horizontalAngleCount >= 1)) {
        throw new Error("Invalid IES data: it has no angles");
    }

    const verticalAngles = read(verticalAngleCount, "vertical angles");
    const horizontalAngles = read(horizontalAngleCount, "horizontal angles");
    const candelaValues: number[][] = [];
    for (let horizontalIndex = 0; horizontalIndex < horizontalAngleCount; horizontalIndex++) {
        candelaValues.push(read(verticalAngleCount, "candela values"));
    }

    return { verticalAngles, horizontalAngles, candelaValues };
}

/**
 * Interpolates the candela values of one horizontal angle at a vertical angle. The luminaire emits no light at the vertical
 * angles outside of the measured range.
 * @param verticalAngles the measured vertical angles, in increasing order
 * @param candelaValues the candela value at each of them
 * @param angle the vertical angle, in degrees
 * @returns the candela value
 */
function InterpolateVertically(verticalAngles: number[], candelaValues: number[], angle: number): number {
    const last = verticalAngles.length - 1;
    if (!(angle >= verticalAngles[0] && angle <= verticalAngles[last])) {
        return 0;
    }
    if (last === 0) {
        return candelaValues[0];
    }
    let index = 0;
    while (index < last - 1 && angle > verticalAngles[index + 1]) {
        index++;
    }
    const width = verticalAngles[index + 1] - verticalAngles[index];
    return width > 0 ? Lerp(candelaValues[index], candelaValues[index + 1], (angle - verticalAngles[index]) / width) : candelaValues[index + 1];
}

/**
 * Maps a horizontal angle to the range a type C file measures, by the symmetry that range implies: 0 to 90 degrees for a
 * profile symmetric in each quadrant, 0 to 180 for one symmetric about the 0-180 plane and 90 to 270 for one symmetric about
 * the 90-270 plane. Other ranges have no symmetry.
 * @param angle the horizontal angle, from 0 to 360 degrees
 * @param first the first measured horizontal angle
 * @param last the last measured horizontal angle
 * @returns the horizontal angle with the same candela values
 */
function ApplyHorizontalSymmetry(angle: number, first: number, last: number): number {
    if (first === 0 && last === 90) {
        angle %= 180;
        return angle > 90 ? 180 - angle : angle;
    }
    if (first === 0 && last === 180) {
        return angle > 180 ? 360 - angle : angle;
    }
    if (first === 90 && last === 270) {
        if (angle < 90) {
            return 180 - angle;
        }
        return angle > 270 ? 540 - angle : angle;
    }
    return angle;
}

/**
 * Interface for IES texture data.
 */
export interface IIESTextureData {
    /**
     * The width of the texture. Its columns are the vertical angles from 0 to 180 degrees, evenly spaced, with the first and
     * last at the poles
     */
    width: number;
    /**
     * The height of the texture. Its rows are the horizontal angles from 0 to 360 degrees, each at the center of its row. The
     * height is 1 when the profile is the same at every horizontal angle
     */
    height: number;
    /** The data of the texture, row after row: the relative intensity at each pair of angles */
    data: Float32Array;
}

/**
 * Generates IES data buffer from a string representing the IES data.
 * @param uint8Array defines the IES data
 * @returns the IES data buffer
 * @see https://ieslibrary.com/browse
 * @see https://playground.babylonjs.com/#UQGPDT#1
 */
export function LoadIESData(uint8Array: Uint8Array): IIESTextureData {
    return _LoadIESDataAtSize(uint8Array);
}

/**
 * @internal
 * Generates the IES texture data at a given size, such as the power-of-2 size an engine that needs one allocated.
 * @param uint8Array defines the IES data
 * @param width the number of columns, 181 (a column for each whole degree) by default
 * @param height the number of rows; by default 360 (a row for each degree), or 1 when the profile is the same at every
 * horizontal angle
 * @returns the IES texture data
 */
export function _LoadIESDataAtSize(uint8Array: Uint8Array, width = VerticalResolution, height?: number): IIESTextureData {
    const decoder = new TextDecoder("utf-8");
    const { verticalAngles, horizontalAngles, candelaValues } = ParseIESData(decoder.decode(uint8Array));

    // Normalize the candela values
    let maxCandela = -1;
    for (const planeValues of candelaValues) {
        for (const value of planeValues) {
            maxCandela = Math.max(maxCandela, value);
        }
    }
    if (maxCandela > 0) {
        for (const planeValues of candelaValues) {
            for (let index = 0; index < planeValues.length; index++) {
                planeValues[index] /= maxCandela;
            }
        }
    }

    // Sample each measured horizontal angle at the vertical angle of each column, from 0 to 180 degrees.
    const planeColumns = candelaValues.map((planeValues) => {
        const columns = new Float32Array(width);
        for (let column = 0; column < width; column++) {
            columns[column] = InterpolateVertically(verticalAngles, planeValues, width > 1 ? (column * 180) / (width - 1) : 0);
        }
        return columns;
    });

    if (height === undefined) {
        const varies = candelaValues.some((planeValues) => planeValues.some((value, index) => value !== candelaValues[0][index]));
        height = varies ? HorizontalResolution : 1;
    }
    if (height === 1) {
        return { width, height, data: planeColumns[0] };
    }

    // Interpolate between the measured horizontal angles at the angle of the center of each row, so that sampling the
    // texture at a horizontal angle reads the profile at that angle.
    const first = horizontalAngles[0];
    const last = horizontalAngles[horizontalAngles.length - 1];
    const data = new Float32Array(width * height);
    for (let row = 0; row < height; row++) {
        let angle = ApplyHorizontalSymmetry(((row + 0.5) * 360) / height, first, last);
        if (angle < first) {
            angle += 360;
        }

        // Without symmetry, the angles past the last measured one lie between it and the first one, 360 degrees further.
        let lower = horizontalAngles.length - 1;
        let upper = 0;
        let lowerAngle = last;
        let upperAngle = first + 360;
        for (let index = 0; index < horizontalAngles.length - 1; index++) {
            if (angle <= horizontalAngles[index + 1]) {
                lower = index;
                upper = index + 1;
                lowerAngle = horizontalAngles[index];
                upperAngle = horizontalAngles[index + 1];
                break;
            }
        }
        const t = upperAngle > lowerAngle ? (angle - lowerAngle) / (upperAngle - lowerAngle) : 0;

        for (let column = 0; column < width; column++) {
            data[row * width + column] = Lerp(planeColumns[lower][column], planeColumns[upper][column], t);
        }
    }

    return { width, height, data };
}
