import { CreateBabylonEsmAdapter } from "../adapters/babylon";
import { ClassicRuntimeAdapter } from "../adapters/classic/classicAdapter";
import { StartRunner } from "./runner";

StartRunner([ClassicRuntimeAdapter, CreateBabylonEsmAdapter()]);
