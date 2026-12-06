// WhatsApp vendor simulator (PLAN H). Template messages, receipts that arrive late (20 minutes of clock time by default), a cost counter.
import { z } from "zod";
import { simulatorsApi } from "@ph/contracts";
import { BaseMessageSchema, startVendorSim } from "./lib/vendor.js";

startVendorSim({
  channel: "whatsapp",
  basePath: "/whatsapp",
  defaultPort: 4103,
  faultsSchema: simulatorsApi.WhatsappFaultsSchema,
  bodySchema: BaseMessageSchema.extend({ template: z.string().min(1), params: z.record(z.string(), z.string()) }),
});
