import { type IFormatter, XmlAttr, XmlName } from "../xml/xml.interfaces";
import { type IXmlSerializerFormatOptions, NumberFormatter } from "../xml/xml.serializer.format";
import {
    type I3mfBase,
    type I3mfBaseMaterials,
    type I3mfBuild,
    type I3mfComponent,
    type I3mfComponents,
    type I3mfItem,
    type I3mfMesh,
    type I3mfMetadata,
    type I3mfMetadataGroup,
    type I3mfModel,
    type I3mfObject,
    type I3mfResources,
    type I3mfTriangle,
    type I3mfTriangles,
    type I3mfVertex,
    type I3mfVertices,
    type ST_ColorValue,
    type ST_Number,
    type ST_ResourceID,
    type ST_ResourceIndex,
    type ST_UriReference,
    type IMatrix3d,
    type ST_Matrix3D,
    ST_Unit,
    ThreeDimModelNamespace,
    ST_ObjectType,
} from "./3mf.interfaces";

/**
 * Transform of a component or a build item, the 12 numbers of a 3x4 matrix.
 */
export class Matrix3d implements IMatrix3d {
    /**
     *
     * @returns
     */
    public static Zero() {
        return new Matrix3d([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }
    /**
     * Creates a matrix.
     * @param values The 12 numbers of the matrix, in the order they are written to the file
     */
    public constructor(public values: ST_Matrix3D) {}

    /**
     *
     * @returns
     */
    public toString(): string {
        return this.values.join(" ");
    }
}

/**
 * Writes a matrix as the whitespace separated list of numbers used by the transform attributes.
 */
export class MatrixFormatter implements IFormatter<Matrix3d> {
    /**
     *
     */
    _f: NumberFormatter;

    /**
     * Creates a formatter.
     * @param o Options that define how the numbers are written
     */
    public constructor(public o: IXmlSerializerFormatOptions) {
        this._f = new NumberFormatter(o);
    }

    /**
     * Formats a matrix.
     * @param x The matrix to format
     * @returns The numbers of the matrix, separated by spaces
     */
    public toString(x: Matrix3d): string {
        return x.values.map((v) => this._f.toString(v)).join(" ");
    }
}

/**
 * Root element of the model part, \<model\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "model" })
export class ThreeMfModel implements I3mfModel {
    // The children are written in the order of the properties below. They are initialized, so that the order doesn't depend on which one is set first.

    /**
     * Metadata names defined by the 3MF core specification.
     */
    public static KnownMeta: Array<string> = ["Title", "Designer", "Description", "Copyright", "LicenseTerms", "Rating", "CreationDate", "ModificationDate", "Application"];

    /**
     *
     */
    @XmlAttr({ name: "unit" })
    unit: ST_Unit = ST_Unit.millimeter;

    /**
     *
     */
    @XmlAttr({ name: "requiredextensions" })
    requiredextensions?: string;

    /**
     *
     */
    @XmlAttr({ name: "recommendedextensions" })
    recommendedextensions?: string;

    /**
     *
     */
    metadata?: Array<I3mfMetadata> = undefined;
    /**
     *
     */
    resources?: I3mfResources = undefined;
    /**
     *
     */
    build?: I3mfBuild = undefined;
}

/**
 * Metadata entry, \<metadata\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "metadata" })
export class ThreeMfMeta implements I3mfMetadata {
    /**
     *
     */
    @XmlAttr({ name: "name" })
    name: string;

    /**
     *
     */
    @XmlAttr({ name: "preserve" })
    preserve?: boolean;

    /**
     *
     */
    @XmlAttr({ name: "type" })
    type?: string;

    /**
     *
     */
    value: string;

    /**
     *
     * @param name
     * @param value
     * @param preserve
     * @param type
     */
    public constructor(name: string, value: string, preserve?: boolean, type?: string) {
        this.name = name;
        this.value = value;
        this.preserve = preserve;
        this.type = type;
    }
}

/**
 * Group of metadata entries of an object or a build item, \<metadatagroup\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "metadatagroup" })
export class ThreeMfMetadataGroup implements I3mfMetadataGroup {
    /**
     *
     */
    metadata: Array<I3mfMetadata> = [];
}

/**
 * Resources that the build items and the components refer to, \<resources\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "resources" })
export class ThreeMfResources implements I3mfResources {
    /**
     * Written before the objects, a resource has to be defined before it is referenced.
     */
    basematerials?: Array<I3mfBaseMaterials> = undefined;
    /**
     *
     */
    object: Array<I3mfObject> = [];
}

/**
 * Object resource with the geometry of a mesh or a list of components, \<object\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "object" })
export class ThreeMfObject implements I3mfObject {
    /**
     *
     */
    @XmlAttr({ name: "id" })
    id: ST_ResourceID;

    /**
     *
     */
    @XmlAttr({ name: "type" })
    type?: ST_ObjectType;

    /**
     *
     */
    @XmlAttr({ name: "thumbnail" })
    thumbnail?: ST_UriReference;

    /**
     *
     */
    @XmlAttr({ name: "partnumber" })
    partnumber?: string;

    /**
     *
     */
    @XmlAttr({ name: "name" })
    name?: string;

    /**
     *
     */
    @XmlAttr({ name: "pid" })
    pid?: ST_ResourceID;

    /**
     *
     */
    @XmlAttr({ name: "pindex" })
    pindex?: ST_ResourceIndex;

    /**
     *
     */
    metadatagroup?: I3mfMetadataGroup;

    /**
     *
     */
    content?: I3mfMesh | I3mfComponents;

    public constructor(id: ST_ResourceID, type = ST_ObjectType.model) {
        this.id = id;
        this.type = type;
    }
}

/**
 * Geometry of an object, \<mesh\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "mesh" })
export class ThreeMfMesh implements I3mfMesh {
    /**
     *
     */
    vertices: I3mfVertices;
    /**
     *
     */
    triangles: I3mfTriangles;

    public constructor(vertices?: I3mfVertices, triangles?: I3mfTriangles) {
        this.vertices = vertices ?? new ThreeMfVertices();
        this.triangles = triangles ?? new ThreeMfTriangles();
    }
}

/**
 * Vertices of a mesh, \<vertices\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "vertices" })
export class ThreeMfVertices implements I3mfVertices {
    /**
     *
     */
    vertex: Array<I3mfVertex> = [];
}

/**
 * Vertex of a mesh, \<vertex\>. The coordinates are in the unit of the model.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "vertex" })
export class ThreeMfVertex implements I3mfVertex {
    /**
     *
     */
    @XmlAttr({ name: "x" })
    x: ST_Number;

    /**
     *
     */
    @XmlAttr({ name: "y" })
    y: ST_Number;

    /**
     *
     */
    @XmlAttr({ name: "z" })
    z: ST_Number;

    public constructor(x: ST_Number = 0, y: ST_Number = 0, z: ST_Number = 0) {
        this.x = x;
        this.y = y;
        this.z = z;
    }
}

/**
 * Triangles of a mesh, \<triangles\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "triangles" })
export class ThreeMfTriangles implements I3mfTriangles {
    /**
     *
     */
    triangle: Array<I3mfTriangle> = [];
}

/**
 * Triangle of a mesh, \<triangle\>. It refers to its vertices by their index.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "triangle" })
export class ThreeMfTriangle implements I3mfTriangle {
    /**
     *
     */
    @XmlAttr({ name: "v1" })
    v1: ST_ResourceIndex;

    /**
     *
     */
    @XmlAttr({ name: "v2" })
    v2: ST_ResourceIndex;

    /**
     *
     */
    @XmlAttr({ name: "v3" })
    v3: ST_ResourceIndex;

    /**
     *
     */
    @XmlAttr({ name: "p1" })
    p1?: ST_ResourceIndex;

    /**
     *
     */
    @XmlAttr({ name: "p2" })
    p2?: ST_ResourceIndex;

    /**
     *
     */
    @XmlAttr({ name: "p3" })
    p3?: ST_ResourceIndex;

    /**
     *
     */
    @XmlAttr({ name: "pid" })
    pid?: ST_ResourceID;

    public constructor(v1: ST_ResourceIndex, v2: ST_ResourceIndex, v3: ST_ResourceIndex) {
        this.v1 = v1;
        this.v2 = v2;
        this.v3 = v3;
    }
}

/**
 * Components that a composite object consists of, \<components\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "components" })
export class ThreeMfComponents implements I3mfComponents {
    /**
     *
     */
    component: Array<I3mfComponent> = [];
}

/**
 * Reference to another object inside of a composite object, \<component\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "component" })
export class ThreeMfComponent implements I3mfComponent {
    /**
     *
     */
    @XmlAttr({ name: "objectid" })
    objectid: ST_ResourceID;

    /**
     *
     */
    @XmlAttr({ name: "transform", formatter: MatrixFormatter })
    transform?: Matrix3d;

    public constructor(objectid: ST_ResourceID, transform?: Matrix3d) {
        this.objectid = objectid;
        this.transform = transform;
    }
}

/**
 * Group of base materials, \<basematerials\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "basematerials" })
export class ThreeMfBaseMaterials implements I3mfBaseMaterials {
    /**
     *
     */
    @XmlAttr({ name: "id" })
    id: ST_ResourceID;

    /**
     *
     */
    base: Array<I3mfBase> = [];

    public constructor(id: ST_ResourceID) {
        this.id = id;
    }
}

/**
 * Base material with its name and display color, \<base\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "base" })
export class ThreeMfBase implements I3mfBase {
    /**
     *
     */
    @XmlAttr({ name: "name" })
    name: string;

    /**
     *
     */
    @XmlAttr({ name: "displaycolor" })
    displaycolor: ST_ColorValue;

    public constructor(name: string, displaycolor: ST_ColorValue) {
        this.name = name;
        this.displaycolor = displaycolor;
    }
}

/**
 * Objects to be produced, \<build\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "build" })
export class ThreeMfBuild implements I3mfBuild {
    /**
     *
     */
    item: Array<I3mfItem> = [];
}

/**
 * Object to be produced and its placement, \<item\>.
 */
@XmlName({ ns: ThreeDimModelNamespace, name: "item" })
export class ThreeMfItem implements I3mfItem {
    /**
     *
     */
    @XmlAttr({ name: "objectid" })
    objectid: ST_ResourceID;

    /**
     *
     */
    @XmlAttr({ name: "transform", formatter: MatrixFormatter })
    transform?: Matrix3d;

    /**
     *
     */
    @XmlAttr({ name: "partnumber" })
    partnumber?: string;

    /**
     *
     */
    metadatagroup?: I3mfMetadataGroup;

    public constructor(objectid: ST_ResourceID, transform?: Matrix3d, partnumber?: string) {
        this.objectid = objectid;
        this.transform = transform;
        this.partnumber = partnumber;
    }
}
