import { type Page } from "@playwright/test";

// Number of texels along each side of the LTC table.
export const LTCSize = 64;

/**
 * Converts a number to the bits of the nearest-below half float. Values below the smallest normal half float become 0.
 * @param value the number to convert
 * @returns the half float bits
 */
function toHalfFloatBits(value: number): number {
    const bits = new Uint32Array(new Float32Array([value]).buffer)[0];
    const sign = (bits >>> 16) & 0x8000;
    const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
    if (exponent <= 0) {
        return sign;
    }
    if (exponent >= 31) {
        return sign | 0x7c00;
    }
    return sign | (exponent << 10) | ((bits >>> 13) & 0x3ff);
}

/**
 * Converts half float bits to a number.
 * @param bits the half float bits
 * @returns the number
 */
function fromHalfFloatBits(bits: number): number {
    const exponent = (bits >>> 10) & 0x1f;
    const mantissa = bits & 0x3ff;
    const value = exponent === 0 ? mantissa * 2 ** -24 : (1 + mantissa / 1024) * 2 ** (exponent - 15);
    return bits & 0x8000 ? -value : value;
}

/**
 * The Schlick Fresnel moment the fixed LTC table stores in a row: (1 - NdotV)^5 for the NdotV the row stands for, as a
 * half float.
 * @param row the row of the table, which stands for sqrt(1 - NdotV) = row / (LTCSize - 1)
 * @returns the moment
 */
export function schlickMomentOfRow(row: number): number {
    const oneMinusNdotV = (row / (LTCSize - 1)) ** 2;
    return fromHalfFloatBits(toHalfFloatBits(oneMinusNdotV ** 5));
}

/**
 * Builds a fixed stand-in for the areaLightsLTC.bin table that RectAreaLight otherwise fetches from the asset host.
 * The table has 64x64 texels indexed by roughness (u) and sqrt(1 - NdotV) (v), and each texel holds 8 half floats: the
 * inverse LTC matrix terms (m11, m13, m31, m33), then the two Fresnel moments and two unused values.
 * Each texel describes a lobe around the normal, the inverse matrix diag(1, 1, roughness^2). It has none of the real
 * table's view-dependent skew, but the highlight it gives narrows with the roughness. Its Fresnel moments are those of
 * a mirror: the norm 1 and the Schlick moment (1 - NdotV)^5, so the moments of a texel give
 * F0 * 1 + (F90 - F0) * (1 - NdotV)^5, Schlick's Fresnel at that view angle.
 * The first texel is not zero, so a test can read it back to know the table is uploaded.
 * @returns the table bytes
 */
function createLTCTable(): Buffer {
    const table = new Uint16Array(LTCSize * LTCSize * 8);
    for (let v = 0; v < LTCSize; v++) {
        const moment = toHalfFloatBits(schlickMomentOfRow(v));
        for (let u = 0; u < LTCSize; u++) {
            const roughness = u / (LTCSize - 1);
            const texel = (v * LTCSize + u) * 8;
            table[texel] = toHalfFloatBits(1);
            table[texel + 3] = toHalfFloatBits(Math.max(roughness * roughness, 0.001));
            table[texel + 4] = toHalfFloatBits(1);
            table[texel + 5] = moment;
        }
    }
    return Buffer.from(table.buffer);
}

/**
 * Serves the fixed LTC table (see createLTCTable) to the page in place of areaLightsLTC.bin, so area lights don't
 * depend on the asset host and their Fresnel is known. Call it before the page loads.
 * @param page the page
 */
export async function routeLTCTableAsync(page: Page): Promise<void> {
    const ltcTable = createLTCTable();
    await page.route("**/areaLightsLTC.bin", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: ltcTable }));
}
