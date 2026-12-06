// SMS vendor simulator (PLAN H). Accepts 100 messages a second, silently drops 2%, sends receipts and answers status queries.
import { z } from "zod";
import { simulatorsApi } from "@ph/contracts";
import { BaseMessageSchema, startVendorSim } from "./lib/vendor.js";

startVendorSim({
  channel: "sms",
  basePath: "/sms",
  defaultPort: 4102,
  faultsSchema: simulatorsApi.SmsFaultsSchema,
  bodySchema: BaseMessageSchema.extend({ text: z.string().min(1).max(1000) }),
});
