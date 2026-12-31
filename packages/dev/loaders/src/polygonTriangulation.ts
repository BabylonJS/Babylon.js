/**
 * Projects a polygon onto the coordinate plane that it faces most, so that its corners are in counterclockwise order.
 * @param corners the vertex index of each corner
 * @param positions the positions of all vertices
 * @param stride the number of values from one position to the next
 * @returns the projected corners, or null when the polygon has no normal
 */
export function ProjectPolygonTo2D(corners: number[], positions: ArrayLike<number>, stride = 3): [number, number][] | null {
    const normal = ComputeNewellNormal(corners, positions, stride);
    const ax = Math.abs(normal[0]);
    const ay = Math.abs(normal[1]);
    const az = Math.abs(normal[2]);
    if (ax + ay + az < 1e-12) {
        return null;
    }

    const dropAxis = ax > ay && ax > az ? 0 : ay > az ? 1 : 2;
    return corners.map((corner) => {
        const x = positions[corner * stride];
        const y = positions[corner * stride + 1];
        const z = positions[corner * stride + 2];
        if (dropAxis === 0) {
            return normal[0] >= 0 ? [y, z] : [z, y];
        }
        if (dropAxis === 1) {
            return normal[1] >= 0 ? [z, x] : [x, z];
        }
        return normal[2] >= 0 ? [x, y] : [y, x];
    });
}

function ComputeNewellNormal(corners: number[], positions: ArrayLike<number>, stride: number): [number, number, number] {
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < corners.length; i++) {
        const current = corners[i] * stride;
        const next = corners[(i + 1) % corners.length] * stride;
        const x0 = positions[current];
        const y0 = positions[current + 1];
        const z0 = positions[current + 2];
        const x1 = positions[next];
        const y1 = positions[next + 1];
        const z1 = positions[next + 2];
        nx += (y0 - y1) * (z0 + z1);
        ny += (z0 - z1) * (x0 + x1);
        nz += (x0 - x1) * (y0 + y1);
    }
    return [nx, ny, nz];
}

/**
 * Gets the area of a polygon.
 * @param points the corners of the polygon
 * @returns the area, which is negative when the corners are in clockwise order
 */
export function GetSignedArea2D(points: [number, number][]): number {
    let area = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        area += a[0] * b[1] - b[0] * a[1];
    }
    return area / 2;
}

/**
 * Tells to which side a path through three points turns.
 * @param a the first point
 * @param b the second point
 * @param c the third point
 * @returns twice the signed area of their triangle, which is positive for a counterclockwise turn
 */
export function Cross2D(a: [number, number], b: [number, number], c: [number, number]): number {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/**
 * Ear clipping on a doubly linked vertex ring. Only reflex vertices can lie inside a candidate ear, so the
 * containment test walks the reflex vertices alone, and the scan resumes after the last clipped ear instead of
 * restarting, which keeps large n-gons (thousands of vertices) at roughly quadratic cost in the reflex count.
 * @param points the corners of the polygon, see {@link ProjectPolygonTo2D}
 * @param isCCW whether the corners are in counterclockwise order
 * @param polygonArea the area of the polygon, see {@link GetSignedArea2D}
 * @returns triangles as local vertex indices, or null when no ear can be found (self-intersecting input)
 */
export function EarClip(points: [number, number][], isCCW: boolean, polygonArea: number): [number, number, number][] | null {
    const n = points.length;
    const prev = new Int32Array(n);
    const next = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        prev[i] = (i + n - 1) % n;
        next[i] = (i + 1) % n;
    }
    // Tolerances scale with the polygon so huge and tiny coordinates behave the same.
    const eps = Math.abs(polygonArea) * 1e-12 + 1e-300;
    const sign = isCCW ? 1 : -1;
    const turn = (i: number): number => sign * Cross2D(points[prev[i]], points[i], points[next[i]]);
    const reflex = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        reflex[i] = turn(i) < -eps ? 1 : 0;
    }
    const inside = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]): boolean => {
        // Inside or on the boundary of the (consistently oriented) triangle
        return sign * Cross2D(a, b, p) >= -eps && sign * Cross2D(b, c, p) >= -eps && sign * Cross2D(c, a, p) >= -eps;
    };

    const triangles: [number, number, number][] = [];
    let remaining = n;
    let i = 0;
    let visitedSinceClip = 0;
    while (remaining > 3) {
        const a = prev[i];
        const c = next[i];
        let clip = false;
        if (!reflex[i]) {
            const t = turn(i);
            if (t <= eps) {
                // Collinear vertex: its ear is a zero-area sliver, kept so every n-gon still yields n - 2 triangles.
                clip = true;
                triangles.push([a, i, c]);
            } else {
                clip = true;
                for (let j = next[c]; j !== a; j = next[j]) {
                    if (reflex[j] && inside(points[j], points[a], points[i], points[c])) {
                        clip = false;
                        break;
                    }
                }
                if (clip) {
                    triangles.push([a, i, c]);
                }
            }
        }
        if (clip) {
            next[a] = c;
            prev[c] = a;
            remaining--;
            reflex[a] = turn(a) < -eps ? 1 : 0;
            reflex[c] = turn(c) < -eps ? 1 : 0;
            i = c;
            visitedSinceClip = 0;
            continue;
        }
        i = c;
        if (++visitedSinceClip > remaining) {
            return null;
        }
    }
    const last = i;
    triangles.push([prev[last], last, next[last]]);
    return triangles;
}
