// DTO types come from the shared zod schemas in @ph/contracts (types only, nothing is bundled).
import type { lookupApi, registrationApi, Role as ContractRole } from "@ph/contracts";

export type Role = ContractRole;
export type LoginRequest = registrationApi.LoginRequest;
export type LoginResponse = registrationApi.LoginResponse;
export type LookupRequest = lookupApi.LookupRequest;
export type LookupResponse = lookupApi.LookupResponse;
export type RevisionView = lookupApi.RevisionView;
export type VerifyResponse = lookupApi.VerifyResponse;
type Infer<T extends { _output: unknown }> = T["_output"];
export type MyStatus = Infer<typeof lookupApi.MyStatusSchema>;
export type TimelineItem = MyStatus["timeline"][number];
