// The one door to the "explain before you act" chunk (lib/explain.mjs): simulation, the consequence explainer, the
// plain sentences and the activity summary. This file is part of app.mjs; the chunk is loaded on demand, also by the
// other lazy chunks (approval, sign, x402, autonomy), which reach it through here so it is bundled exactly once.
export const loadExplain = () => import("./run.ts");
