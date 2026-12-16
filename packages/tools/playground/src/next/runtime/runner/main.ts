import { CreateBabylonEsmAdapter } from "../adapters/babylon";
import { ClassicRuntimeAdapter } from "../adapters/classic/classicAdapter";
import { EsmModuleRuntimeAdapter } from "../adapters/esmModuleAdapter";
import { StartRunner } from "./runner";

StartRunner([ClassicRuntimeAdapter, CreateBabylonEsmAdapter(), EsmModuleRuntimeAdapter]);
