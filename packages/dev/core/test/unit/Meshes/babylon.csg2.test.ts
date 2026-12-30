import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CreateBoxVertexData } from "core/Meshes/Builders/boxBuilder";
import { CSG2, InitializeCSG2Async } from "core/Meshes/csg2";

let mergeReturnsCopy = false;
let manifoldInput: MeshStub | undefined;

/** Stands in for the Manifold mesh, which is not loaded in unit tests. */
class MeshStub {
    public merged = false;

    public merge(): boolean | MeshStub {
        if (mergeReturnsCopy) {
            const copy = new MeshStub();
            copy.merged = true;
            return copy;
        }
        this.merged = true;
        return true;
    }
}

class ManifoldStub {
    public static reserveIDs() {
        return 1;
    }

    public constructor(mesh: MeshStub) {
        manifoldInput = mesh;
    }
}

describe("CSG2", () => {
    beforeAll(async () => {
        await InitializeCSG2Async({ manifoldInstance: ManifoldStub, manifoldMeshInstance: MeshStub });
    });

    beforeEach(() => {
        manifoldInput = undefined;
    });

    it.each([
        ["updates the mesh in place (manifold-3d v3.5.5)", false],
        ["returns a merged copy (manifold-3d v4.0.0)", true],
    ])("builds the manifold from the merged mesh when merge() %s", (_label, returnsCopy) => {
        mergeReturnsCopy = returnsCopy;

        CSG2.FromVertexData(CreateBoxVertexData({ size: 1 }));

        expect(manifoldInput?.merged).toBe(true);
    });
});
