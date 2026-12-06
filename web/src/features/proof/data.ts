import { useQuery } from "@tanstack/react-query";
import { ApiError } from "../../lib/api";
import type { LedgerFile, RequirementsFile, ScenarioRunsFile } from "./types";

async function getStatic<T>(name: string, signal: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${import.meta.env.BASE_URL}proof/${name}`, { signal, headers: { accept: "application/json" } });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", "", "");
  }
  if (!res.ok) throw new ApiError(res.status, "ERROR", "The proof file is missing.", "");
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, "BAD_RESPONSE", "The proof file could not be read.", "");
  }
}

const STATIC = { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } as const;

export function useRequirements() {
  return useQuery({ queryKey: ["proof", "requirements"], queryFn: ({ signal }) => getStatic<RequirementsFile>("requirements.json", signal), ...STATIC });
}

export function useLedger() {
  return useQuery({ queryKey: ["proof", "ledger"], queryFn: ({ signal }) => getStatic<LedgerFile>("ledger.json", signal), ...STATIC });
}

export function useScenarioRuns() {
  return useQuery({ queryKey: ["proof", "scenario-runs"], queryFn: ({ signal }) => getStatic<ScenarioRunsFile>("scenario-runs.json", signal), ...STATIC });
}
