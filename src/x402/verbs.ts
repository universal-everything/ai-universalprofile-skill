import { defineVerb } from "../core/verbs.ts";

defineVerb({
  name: "x402 pay",
  group: "x402",
  risk: "write",
  summary: "Preview or pay for one HTTPS GET as a deployed profile using x402 v2 and native USDC on Base or Base Sepolia.",
  description: "Use --chain and --dry-run first. Paying requires the returned quote and the human's fresh --approval. A failed paid request may still settle. Never retry automatically.",
  params: [
    { name: "url", type: "string", required: true, positional: 0, description: "Public HTTPS resource on port 443, without credentials or a fragment." },
    { name: "max-usdc", type: "string", required: true, description: "Maximum price in USDC, e.g. 0.05 (at most six decimal places)." },
    { name: "quote", type: "string", description: "Single-use confirmation from the preview of this exact request, valid for five minutes." },
  ],
  async run(ctx, args) {
    return (await import("./run.ts")).pay(ctx, args);
  },
});
