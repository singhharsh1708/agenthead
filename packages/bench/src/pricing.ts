export {
  calculateCost,
  calculateCostEstimate,
  type CacheWriteTokensByTtl,
  equivalentCost,
  localRates,
  parsePricingTable,
  type CompleteUsage,
  type PricingTable,
  type Rates,
  type Usage,
} from "@agenthead/core";

import { parsePricingTable } from "@agenthead/core";

/** Synthetic example rates for the offline fake agent. */
export const examplePricing = parsePricingTable({
  fake: { input: 1, output: 2, cached: 0.25 },
});
