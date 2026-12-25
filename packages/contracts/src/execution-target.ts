export * from "../../../shared/execution-target";
export type Id = string;
export type UnixMs = number;
export interface ContractCapabilitiesV1 {
  schema: "feynest/capabilities/v1";
  protocols: { cloud: number[]; execution: number[]; outbox: number[] };
  features: string[];
  minSupportedClientBuild?: string;
}
