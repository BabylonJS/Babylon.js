/**
 * Encodes source to Base64 via UTF-8 when it cannot be stored as ASCII alone.
 *
 * @param source - The string to encode.
 * @returns The Base64-encoded string, or `undefined` for ASCII source.
 */
export function EncodeUnicode(source: string): string | undefined {
    const encoder = new TextEncoder();
    const buffer = encoder.encode(source);
    let testData = "";
    for (let i = 0; i < buffer.length; i++) {
        testData += String.fromCharCode(buffer[i]);
    }
    if (testData === source) {
        return undefined;
    }
    // The byte string is safe to pass to btoa.
    return btoa(testData);
}
