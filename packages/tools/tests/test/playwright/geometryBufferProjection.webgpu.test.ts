import { test } from "@playwright/test";
import { expectGeometryBufferProjection, renderGeometryBufferProjectionAsync } from "./geometryBufferProjection.shared";

test("GeometryBufferRenderer matches color-pass coverage on translated meshes across projection orders", async ({ page }) => {
    const results = await renderGeometryBufferProjectionAsync(page, "webgpu");
    test.skip(!!results.unsupported, results.unsupported);
    expectGeometryBufferProjection(results);
});
