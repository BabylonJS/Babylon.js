import { describe, expect, it } from "vitest";
import { Grid } from "../../src/2D/controls/grid";
import { Rectangle } from "../../src/2D/controls/rectangle";

function getDefinitions(grid: Grid, width: number, height: number) {
    grid._currentMeasure.copyFromFloats(0, 0, width, height);
    let result: { lefts: number[]; tops: number[]; widths: number[]; heights: number[] } | undefined;
    grid["_getGridDefinitions"]((lefts: number[], tops: number[], widths: number[], heights: number[]) => {
        result = { lefts, tops, widths, heights };
    });
    return result!;
}

describe("Grid", () => {
    it("fills the grid exactly with rows and columns whose sizes are not whole pixels", () => {
        const grid = new Grid("grid");
        for (let i = 0; i < 3; i++) {
            grid.addRowDefinition(1 / 3);
        }
        for (let i = 0; i < 6; i++) {
            grid.addColumnDefinition(1 / 6);
        }

        const { lefts, tops, widths, heights } = getDefinitions(grid, 100, 200);

        // 200 / 3 is 66.67 and 100 / 6 is 16.67, which rounded one by one add up to 201 and 102 pixels
        expect(heights).toEqual([67, 66, 67]);
        expect(tops).toEqual([0, 67, 133]);
        expect(widths).toEqual([17, 16, 17, 17, 16, 17]);
        expect(lefts).toEqual([0, 17, 33, 50, 67, 83]);
    });

    it("shares what pixel rows and columns leave between the others", () => {
        const grid = new Grid("grid");
        grid.addRowDefinition(0.5);
        grid.addRowDefinition(10, true);
        grid.addRowDefinition(0.5);
        grid.addColumnDefinition(25, true);
        grid.addColumnDefinition(1);

        const { lefts, tops, widths, heights } = getDefinitions(grid, 100, 101);

        expect(heights).toEqual([46, 10, 45]);
        expect(tops).toEqual([0, 46, 56]);
        expect(widths).toEqual([25, 75]);
        expect(lefts).toEqual([0, 25]);
    });

    it("does not let the final edge exceed a fractional grid span", () => {
        // Math.round(1.0 * 50.5) = 51, which is past the 50.5px grid.
        // The fix caps each endpoint at availableHeight/availableWidth.
        const grid = new Grid("grid");
        grid.addRowDefinition(0.5);
        grid.addRowDefinition(0.5);
        grid.addColumnDefinition(0.5);
        grid.addColumnDefinition(0.5);

        const { tops, heights, lefts, widths } = getDefinitions(grid, 50.5, 50.5);

        expect(tops[1] + heights[1]).toBeLessThanOrEqual(50.5);
        expect(lefts[1] + widths[1]).toBeLessThanOrEqual(50.5);
    });

    it("does not produce a negative row or column size when the fraction is above 0.5", () => {
        // With availableHeight=50.7 and rows [0.998, 0.002], the first endpoint rounds to 51.
        // Before the start cap, row 2 starts at 51 but ends at min(51, 50.7)=50.7, giving height -0.3.
        const grid = new Grid("grid");
        grid.addRowDefinition(0.998);
        grid.addRowDefinition(0.002);

        const { tops, heights } = getDefinitions(grid, 100, 50.7);

        expect(heights[0]).toBeGreaterThanOrEqual(0);
        expect(heights[1]).toBeGreaterThanOrEqual(0);
        // Each row starts where the previous one ends.
        expect(tops[1]).toBe(tops[0] + heights[0]);
    });

    it("keeps a control in its cell when its zIndex changes", () => {
        const grid = new Grid("grid");
        grid.addRowDefinition(0.5);
        grid.addRowDefinition(0.5);
        grid.addColumnDefinition(0.5);
        grid.addColumnDefinition(0.5);

        const first = new Rectangle("first");
        const second = new Rectangle("second");
        grid.addControl(first, 1, 1);
        grid.addControl(second, 1, 1);

        const getCellNames = () => grid.getChildrenAt(1, 1)?.map((control) => control.name);

        first.zIndex = 5;

        expect(getCellNames()).toEqual(["second", "first"]);
        expect(grid.getChildCellInfo(first)).toBe("1:1");
        expect(grid.children.map((control) => control.name)).toEqual(["first", "second"]);
        expect(first.parent).toBe(grid);

        // The grid itself draws the containers of its cells only
        expect(grid._children).toHaveLength(1);
        expect(grid._children[0]).toBe(grid.cells["1:1"]);

        // The parent is still the grid, so a second change has to work as well
        first.zIndex = -1;

        expect(getCellNames()).toEqual(["first", "second"]);

        grid.removeControl(first);

        expect(getCellNames()).toEqual(["second"]);
        expect(grid.children.map((control) => control.name)).toEqual(["second"]);
        expect(first.parent).toBeNull();
    });
});
