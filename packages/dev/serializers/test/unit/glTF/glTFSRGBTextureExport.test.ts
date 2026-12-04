import { describe, it, expect } from "vitest";

import { EncodeLinearRGBAsSRGB } from "serializers/exportImageUtils";

const SRGB = (linear: number) => (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);

describe("EncodeLinearRGBAsSRGB", () => {
    it("encodes every linear byte with the sRGB transfer function, and keeps alpha", () => {
        const bytes = Uint8Array.from({ length: 256 * 4 }, (_, i) => (i % 4 === 3 ? 255 - (i >> 2) : i >> 2));
        const encoded = EncodeLinearRGBAsSRGB(bytes);
        for (let byte = 0; byte < 256; byte++) {
            const expected = Math.round(SRGB(byte / 255) * 255);
            expect(Array.from(encoded.subarray(byte * 4, byte * 4 + 4))).toEqual([expected, expected, expected, 255 - byte]);
        }
        expect(Array.from(EncodeLinearRGBAsSRGB(new Uint8Array([0, 1, 128, 77])))).toEqual([0, 13, 188, 77]);
    });

    it("encodes float texels before quantizing them, and clamps them", () => {
        const encoded = EncodeLinearRGBAsSRGB(new Float32Array([0.5, 0.002, 1.5, 0.5, -1, 0, 1, 2]));
        // A linear 0.002 quantizes to byte 1, which encodes as 13, so encoding the float keeps the dark value.
        expect(Array.from(encoded)).toEqual([188, 7, 255, 128, 0, 0, 255, 255]);
    });
});
