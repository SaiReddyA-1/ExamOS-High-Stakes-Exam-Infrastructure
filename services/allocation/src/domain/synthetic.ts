// Sizes for the synthetic population (POST /control/synthetic-load). Pure arithmetic, unit tested.

export const SYNTHETIC_DISTRICTS = 30;

/** 5% headroom over the applicants, spread evenly over centres and the 3 shifts. */
const HEADROOM_PERMILLE = 1050;

export interface SyntheticCapacity {
  perShift: number;
  scribe: number;
  ground: number;
  general: number;
}

/**
 * Seats per centre and shift. Accessible seats are sized above the synthetic need rates (1% scribe,
 * 5% ground floor): 1.5% scribe and 6% ground, rounded up, so every need can be met.
 */
export function syntheticCapacity(applicants: number, centres: number): SyntheticCapacity {
  const perShift = Math.max(1, Math.ceil((applicants * HEADROOM_PERMILLE) / (1000 * centres * 3)));
  const scribe = Math.ceil((perShift * 15) / 1000);
  const ground = Math.ceil((perShift * 60) / 1000);
  return { perShift, scribe, ground, general: Math.max(0, perShift - scribe - ground) };
}
