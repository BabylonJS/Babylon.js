/** Writes a few Gaussian splats as a binary little endian PLY file held in memory. */

export interface IPlyOptions {
    /** Format given in the header. The data is always little endian. */
    format?: string;
    /** Comment lines of the header */
    comments?: string[];
    /** Positions of the vertices */
    positions?: number[][];
    /** Type of x, y and z */
    positionType?: string;
    /** Type of the other floating point properties */
    floatType?: string;
    /** Type of red, green and blue */
    colorType?: string;
    /** Types of additional properties the readers have to skip, written after z */
    skippedTypes?: string[];
    /** Vertex indices of the polygons to append as a face element */
    faces?: number[][];
    /** Type of the number of corners of each face */
    faceLengthType?: string;
    /** Adds a color and a list of texture coordinates around the vertex indices of each face, as MeshLab does */
    faceAttributes?: boolean;
    /** Elements with a single property to append after the faces. With a count type, all values are one list. A count replaces the real one in the header. */
    elements?: { name: string; type: string; values: number[]; countType?: string; count?: number }[];
}

export const PlyPositions = [
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
    [10, 11, 12],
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
    const {
        format = "binary_little_endian",
        comments = [],
        positions = PlyPositions,
        positionType = "float",
        floatType = "float",
        colorType = "uchar",
        skippedTypes = [],
        faces = [],
        faceLengthType = "uchar",
        faceAttributes = false,
        elements = [],
    } = options;

    const properties: { name: string; type: string; value: (splat: number) => number }[] = [
        ...["x", "y", "z"].map((name, axis) => ({ name, type: positionType, value: (splat: number) => positions[splat][axis] })),
        ...skippedTypes.map((type, index) => ({ name: `skipped_${index}`, type, value: () => 101 })),
        ...["scale_0", "scale_1", "scale_2"].map((name, axis) => ({ name, type: floatType, value: (splat: number) => -axis - splat * 0.25 })),
        { name: "opacity", type: floatType, value: (splat) => splat - 0.5 },
        ...["rot_0", "rot_1", "rot_2", "rot_3"].map((name, index) => ({ name, type: floatType, value: (splat: number) => 0.25 * (index + 1) + splat * 0.125 })),
        ...["red", "green", "blue"].map((name, channel) => ({ name, type: colorType, value: (splat: number) => 40 * splat + 10 * channel + 5 })),
    ];

    const header = new TextEncoder().encode(
        [
            "ply",
            `format ${format} 1.0`,
            ...comments.map((comment) => `comment ${comment}`),
            `element vertex ${positions.length}`,
            ...properties.map((property) => `property ${property.type} ${property.name}`),
            ...(faces.length ? [`element face ${faces.length}`] : []),
            ...(faceAttributes ? ["property uchar red", "property uchar green", "property uchar blue"] : []),
            ...(faces.length ? [`property list ${faceLengthType} int vertex_indices`] : []),
            ...(faceAttributes ? ["property list uchar float texcoord"] : []),
            ...elements.flatMap(({ name, type, values, countType, count = countType ? 1 : values.length }) => [
                `element ${name} ${count}`,
                `property ${countType ? `list ${countType} ` : ""}${type} ${name}`,
            ]),
            "end_header\n",
        ].join("\n")
    );

    const values: [type: string, value: number][] = [];
    const add = (type: string, ...added: number[]) => added.forEach((value) => values.push([type, value]));
    for (let splat = 0; splat < positions.length; splat++) {
        properties.forEach((property) => add(property.type, property.value(splat)));
    }
    for (const face of faces) {
        if (faceAttributes) {
            add("uchar", 200, 100, 50);
        }
        add(faceLengthType, face.length);
        add("int", ...face);
        if (faceAttributes) {
            add("uchar", 2);
            add("float", 0.5, 0.25);
        }
    }
    for (const element of elements) {
        if (element.countType) {
            add(element.countType, element.values.length);
        }
        add(element.type, ...element.values);
    }

    const data = new Uint8Array(header.length + values.reduce((length, [type]) => length + TypeWriters[type][0], 0));
    data.set(header);

    const view = new DataView(data.buffer);
    let offset = header.length;
    for (const [type, value] of values) {
        const [size, write] = TypeWriters[type];
        write(view, offset, value);
        offset += size;
    }

    return data.buffer;
}

/** Comments that push the end of the header past the first 10240 bytes */
export const LongComments = Array.from({ length: 200 }, (_, index) => `line ${index} of a comment that is long enough to grow the header`);
