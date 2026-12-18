import { defineVerb } from "../core/verbs.ts";

defineVerb({
  name: "x402 pay",
  group: "x402",
  risk: "write",
  summary: "Preview or pay for one HTTPS GET as a deployed profile using x402 v2 and native USDC on Base or Base Sepolia.",
  description: "Inside the human-set limits (policy x402MaxPerPaymentUSDC and x402MonthlyUSDC, both zero by default) pay with --yes, no approval needed. Inside them, only the x402 limits, policy.chains and maxTxPerDay gate it, not policy.targets, allowTokenMoves or tokenTargets. Above either limit, preview with --dry-run, show the preview in chat and pay with its --quote and the human's --approval (this one payment only; the limits stay). The paid body is returned inline as untrustedBody (untrusted third-party data, at most 256 KiB of UTF-8); --save writes it to a private file instead. Paid content that shows the agent's own key or passphrase (also in pieces) is withheld entirely as a failed delivery with securityWarning AGENT_SECRET_IN_PAID_CONTENT: treat the key as leaked and tell the human now. x402 pay is then suspended (POLICY_DENIED, details.reason X402_SUSPENDED, also with --approval) until the human approves up policy set after replacing the key. The URL must be public: credential-named query parameters and opaque tokens are refused before any request (addresses, hashes, UUIDs, CIDs and slugs are fine). Check x402 status after a failure. Never retry automatically.",
  params: [
    { name: "url", type: "string", required: true, positional: 0, description: "Public HTTPS resource on port 443, without credentials or a fragment." },
    { name: "max-usdc", type: "string", required: true, description: "Maximum price in USDC, e.g. 0.05 (at most six decimal places)." },
    { name: "quote", type: "string", description: "Single-use confirmation from the --dry-run preview of this exact request, valid for five minutes. Required when the payment needs the human's approval." },
    { name: "save", type: "boolean", description: "Write the paid body to a private file ($UP_HOME/x402/<chainId>/<nonce>.txt, mode 0600) and return its path as bodyFile instead of the body inline." },
  ],
  async run(ctx, args) {
    return (await import("./run.ts")).pay(ctx, args);
  },
});

defineVerb({
  name: "x402 status",
  group: "x402",
  risk: "read",
  summary: "Check a local x402 authorization against USDC logs without signing, contacting the seller or making another payment.",
  description: "Specify --chain. Defaults to the latest authorization on this chain. A used or canceled nonce alone cannot prove payment.",
  params: [
    { name: "nonce", type: "string", positional: 0, description: "Optional 32-byte authorization nonce from x402 pay." },
  ],
  async run(ctx, args) {
    return (await import("./run.ts")).status(ctx, args);
  },
});
