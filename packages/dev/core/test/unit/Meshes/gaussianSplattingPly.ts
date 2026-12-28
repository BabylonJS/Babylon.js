/** Writes a few Gaussian splats as a binary little endian PLY file held in memory. */

export interface IPlyOptions {
    /** Comment lines of the header */
    comments?: string[];
    /** Type of x, y and z */
    positionType?: string;
    /** Type of the other floating point properties */
    floatType?: string;
    /** Type of red, green and blue */
    colorType?: string;
    /** Types of additional properties the readers have to skip, written after z */
    skippedTypes?: string[];
    /** Triangles to append as a face element */
    faces?: number[][];
}

export const PlyPositions = [
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
];

const TypeWriters: Record<string, [size: number, write: (view: DataView, offset: number, value: number) => void]> = {
    char: [1, (view, offset, value) => view.setInt8(offset, value)],
    int8: [1, (view, offset, value) => view.setInt8(offset, value)],
    uchar: [1, (view, offset, value) => view.setUint8(offset, value)],
    uint8: [1, (view, offset, value) => view.setUint8(offset, value)],
    short: [2, (view, offset, value) => view.setInt16(offset, value, true)],
    int16: [2, (view, offset, value) => view.setInt16(offset, value, true)],
    int: [4, (view, offset, value) => view.setInt32(offset, value, true)],
    int32: [4, (view, offset, value) => view.setInt32(offset, value, true)],
    uint: [4, (view, offset, value) => view.setUint32(offset, value, true)],
    uint32: [4, (view, offset, value) => view.setUint32(offset, value, true)],
    float: [4, (view, offset, value) => view.setFloat32(offset, value, true)],
    float32: [4, (view, offset, value) => view.setFloat32(offset, value, true)],
    double: [8, (view, offset, value) => view.setFloat64(offset, value, true)],
    float64: [8, (view, offset, value) => view.setFloat64(offset, value, true)],
};

export function BuildSplatPly(options: IPlyOptions = {}): ArrayBuffer {
    const { comments = [], positionType = "float", floatType = "float", colorType = "uchar", skippedTypes = [], faces = [] } = options;

    const properties: { name: string; type: string; value: (splat: number) => number }[] = [
        ...["x", "y", "z"].map((name, axis) => ({ name, type: positionType, value: (splat: number) => PlyPositions[splat][axis] })),
        ...skippedTypes.map((type, index) => ({ name: `skipped_${index}`, type, value: () => 101 })),
        ...["scale_0", "scale_1", "scale_2"].map((name, axis) => ({ name, type: floatType, value: (splat: number) => -axis - splat * 0.25 })),
        { name: "opacity", type: floatType, value: (splat) => splat - 0.5 },
        ...["rot_0", "rot_1", "rot_2", "rot_3"].map((name, index) => ({ name, type: floatType, value: (splat: number) => 0.25 * (index + 1) + splat * 0.125 })),
        ...["red", "green", "blue"].map((name, channel) => ({ name, type: colorType, value: (splat: number) => 40 * splat + 10 * channel + 5 })),
    ];

    const header = new TextEncoder().encode(
        [
            "ply",
            "format binary_little_endian 1.0",
            ...comments.map((comment) => `comment ${comment}`),
            `element vertex ${PlyPositions.length}`,
            ...properties.map((property) => `property ${property.type} ${property.name}`),
            ...(faces.length ? [`element face ${faces.length}`, "property list uchar int vertex_indices"] : []),
            "end_header\n",
        ].join("\n")
    );

    const rowLength = properties.reduce((length, property) => length + TypeWriters[property.type][0], 0);
    const data = new Uint8Array(header.length + rowLength * PlyPositions.length + 13 * faces.length);
    data.set(header);

    const view = new DataView(data.buffer);
    let offset = header.length;
    for (let splat = 0; splat < PlyPositions.length; splat++) {
        for (const property of properties) {
            const [size, write] = TypeWriters[property.type];
            write(view, offset, property.value(splat));
            offset += size;
        }
    }
    for (const face of faces) {
        view.setUint8(offset++, face.length);
        for (const index of face) {
            view.setInt32(offset, index, true);
            offset += 4;
        }
    }

    return data.buffer;
}

/** Comments that push the end of the header past the first 10240 bytes */
export const LongComments = Array.from({ length: 200 }, (_, index) => `line ${index} of a comment that is long enough to grow the header`);
