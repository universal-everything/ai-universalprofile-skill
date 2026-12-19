// Universal Profile skill — token transfer planning and holdings discovery (loaded on demand by app.mjs)
// Universal Profile Agent Skill v2.0.0 — MIT-0 — https://github.com/universal-everything/ai-universalprofile-skill
// Built from source fingerprint 2a0a2799f057 (sha256 of the bundled src/ modules and build inputs) with `npm ci && npm run build` (esbuild, unminified). Do not edit; edit src/ instead.
import { $s0, $s1, $s2, $s3, $s4, $s5, $s8, $s10, $s40 } from "./app.mjs";
import { createRequire as __upCreateRequire } from "node:module";
const require = __upCreateRequire(import.meta.url);


// src/tokens/plan.ts
import { encodeFunctionData, getAddress, maxUint256, zeroAddress } from "./vendor-viem.mjs";
const { UpError } = $s10;
const { detectStandards, supportsLsp1 } = $s1;
const { lsp17Extensions } = $s3;
const { read, tryRead } = $s4;
const { describeCall } = $s0;
const { ERC1155_ABI, ERC20_ABI, ERC721_ABI, LSP7_ABI, LSP8_ABI, assetLabel, formatAmount, formatLsp8TokenId, parseAmount, parseLsp8TokenId, parseUintTokenId } = $s40;
const { APPROVE_MODES } = $s40;
function call(to, abi, functionName, args, value = 0n) {
  const data = encodeFunctionData({ abi, functionName, args });
  const fn = abi.find((x) => x.type === "function" && x.name === functionName && x.inputs.length === args.length);
  return { exec: { operation: 0, to, value, data }, decoded: fn ? describeCall(fn, args) : `${functionName}(…)` };
}
async function inspectRecipient(ctx, chainId, to) {
  const d = await detectStandards(ctx, chainId, to);
  return { address: to, kind: d.kind, lsp1: supportsLsp1(d), isProfile: !!d.interfaces.LSP0ERC725Account, detection: d };
}
function decideForce(r, explicit) {
  if (explicit !== void 0) {
    if (!explicit && !r.lsp1) {
      throw new UpError("BAD_ARGS", `--force false will revert: ${r.address} is ${r.kind === "contract" ? "a contract without LSP1 UniversalReceiver" : "an EOA"}`, {
        hint: "force=false only works for recipients implementing LSP1 (e.g. Universal Profiles); use --force true to send anyway"
      });
    }
    return { force: explicit, reason: explicit ? "force=true requested: any recipient accepted, no LSP1 check" : "force=false requested: recipient implements LSP1 and is notified" };
  }
  if (r.kind !== "contract") return { force: true, reason: `recipient is ${r.kind === "eoa" ? "an EOA" : "a delegated EOA"}: force=true is required (EOAs cannot implement LSP1)` };
  if (r.lsp1) return { force: false, reason: `recipient implements LSP1${r.isProfile ? " (Universal Profile)" : ""}: force=false (safe; recipient is notified)` };
  throw new UpError("BAD_ARGS", `recipient ${r.address} is a contract that does not implement LSP1 UniversalReceiver; the tokens could be stuck there`, {
    hint: "double-check the recipient; if it can really handle the tokens, re-run with --force true"
  });
}
async function hasExtension(ctx, chainId, account, selector) {
  try {
    return (await lsp17Extensions(ctx, chainId, account, [selector])).length > 0;
  } catch {
    return false;
  }
}
async function planTransfer(ctx, chainId, profile, asset, o) {
  const to = getAddress(o.to);
  if (to.toLowerCase() === profile.toLowerCase()) throw new UpError("BAD_ARGS", "recipient is the profile itself");
  if (to === zeroAddress) throw new UpError("BAD_ARGS", "refusing to transfer to the zero address (that is a burn)");
  const data = o.data ?? "0x";
  const label = assetLabel(asset);
  const rcpt = await inspectRecipient(ctx, chainId, to);
  const warnings = [...asset.warnings];
  const details = { asset: asset.address, standard: asset.standard, recipient: to, recipientKind: rcpt.kind, recipientIsProfile: rcpt.isProfile, recipientLsp1: rcpt.lsp1 };
  switch (asset.standard) {
    case "LSP7": {
      const amount = parseAmount(o.amount, asset.decimals, o.raw);
      if (amount === 0n) throw new UpError("BAD_ARGS", "--amount must be greater than zero");
      const bal = await read(ctx, chainId, { address: asset.address, abi: LSP7_ABI(), functionName: "balanceOf", args: [profile] });
      if (bal < amount) throw new UpError("BAD_ARGS", `insufficient balance: profile holds ${formatAmount(bal, asset.decimals)}, transfer needs ${formatAmount(amount, asset.decimals)}`, { details: { balance: bal, amount } });
      const f = decideForce(rcpt, o.force);
      warnings.push(f.reason);
      const c = call(asset.address, LSP7_ABI(), "transfer", [profile, to, amount, f.force, data]);
      Object.assign(details, { amount: amount.toString(), amountFormatted: formatAmount(amount, asset.decimals), decimals: asset.decimals, force: f.force });
      return { calls: [c.exec], decoded: c.decoded, description: `transfer ${formatAmount(amount, asset.decimals)} ${label} from ${profile} to ${to} (force=${f.force})`, warnings, details };
    }
    case "LSP8": {
      const tokenId = parseLsp8TokenId(o.tokenId, asset.tokenIdFormat);
      const owner = await tryRead(ctx, chainId, { address: asset.address, abi: LSP8_ABI(), functionName: "tokenOwnerOf", args: [tokenId] });
      if (!owner.ok) throw new UpError("BAD_ARGS", `token id ${tokenId} does not exist on ${asset.address}`, { details: { error: owner.error } });
      if (owner.value.toLowerCase() !== profile.toLowerCase()) throw new UpError("BAD_ARGS", `token id ${formatLsp8TokenId(tokenId, asset.tokenIdFormat)} is owned by ${owner.value}, not by the profile`);
      const f = decideForce(rcpt, o.force);
      warnings.push(f.reason);
      const c = call(asset.address, LSP8_ABI(), "transfer", [profile, to, tokenId, f.force, data]);
      Object.assign(details, { tokenId, tokenIdReadable: formatLsp8TokenId(tokenId, asset.tokenIdFormat), force: f.force });
      return { calls: [c.exec], decoded: c.decoded, description: `transfer ${label} token ${formatLsp8TokenId(tokenId, asset.tokenIdFormat)} from ${profile} to ${to} (force=${f.force})`, warnings, details };
    }
    case "ERC20": {
      if (o.force !== void 0) warnings.push("--force has no meaning for ERC-20 and was ignored");
      const amount = parseAmount(o.amount, asset.decimals, o.raw);
      if (amount === 0n) throw new UpError("BAD_ARGS", "--amount must be greater than zero");
      const bal = await read(ctx, chainId, { address: asset.address, abi: ERC20_ABI, functionName: "balanceOf", args: [profile] });
      if (bal < amount) throw new UpError("BAD_ARGS", `insufficient balance: profile holds ${formatAmount(bal, asset.decimals)}, transfer needs ${formatAmount(amount, asset.decimals)}`, { details: { balance: bal, amount } });
      if (rcpt.kind === "contract" && !rcpt.isProfile) warnings.push("recipient is a contract: ERC-20 has no receiver hook, tokens sent to a contract that cannot move them are lost");
      const c = call(asset.address, ERC20_ABI, "transfer", [to, amount]);
      Object.assign(details, { amount: amount.toString(), amountFormatted: formatAmount(amount, asset.decimals), decimals: asset.decimals });
      return { calls: [c.exec], decoded: c.decoded, description: `transfer ${formatAmount(amount, asset.decimals)} ${label} from ${profile} to ${to}`, warnings, details };
    }
    case "ERC721": {
      const id = parseUintTokenId(o.tokenId);
      const owner = await tryRead(ctx, chainId, { address: asset.address, abi: ERC721_ABI, functionName: "ownerOf", args: [id] });
      if (!owner.ok) throw new UpError("BAD_ARGS", `token id ${id} does not exist on ${asset.address}`);
      if (owner.value.toLowerCase() !== profile.toLowerCase()) throw new UpError("BAD_ARGS", `token id ${id} is owned by ${owner.value}, not by the profile`);
      const safe = o.safe ?? true;
      if (safe && rcpt.kind === "contract") {
        if (rcpt.isProfile) {
          if (!await hasExtension(ctx, chainId, to, "0x150b7a02")) {
            throw new UpError("BAD_ARGS", `safeTransferFrom to Universal Profile ${to} will revert: it has no onERC721Received LSP17 extension (ERCTokenCallbacks) registered`, {
              hint: "ask the recipient to register the ERCTokenCallbacks extension, or use --safe false (transferFrom, no receiver check)"
            });
          }
          warnings.push("recipient Universal Profile has the onERC721Received extension: safeTransferFrom will succeed");
        } else warnings.push("recipient is a contract: safeTransferFrom reverts unless it implements onERC721Received");
      }
      if (!safe) warnings.push("transferFrom skips the ERC-721 receiver check: a contract recipient that cannot handle NFTs would lock the token");
      if (o.force !== void 0) warnings.push("--force has no meaning for ERC-721 and was ignored");
      const c = safe ? call(asset.address, ERC721_ABI, "safeTransferFrom", [profile, to, id, data]) : call(asset.address, ERC721_ABI, "transferFrom", [profile, to, id]);
      Object.assign(details, { tokenId: id.toString(), method: safe ? "safeTransferFrom" : "transferFrom" });
      return { calls: [c.exec], decoded: c.decoded, description: `transfer ${label} token #${id} from ${profile} to ${to} via ${safe ? "safeTransferFrom" : "transferFrom"}`, warnings, details };
    }
    case "ERC1155": {
      const id = parseUintTokenId(o.tokenId);
      const amount = parseAmount(o.amount ?? "1", 0, true);
      if (amount === 0n) throw new UpError("BAD_ARGS", "--amount must be greater than zero");
      const bal = await read(ctx, chainId, { address: asset.address, abi: ERC1155_ABI, functionName: "balanceOf", args: [profile, id] });
      if (bal < amount) throw new UpError("BAD_ARGS", `insufficient balance of id ${id}: profile holds ${bal}, transfer needs ${amount}`);
      if (rcpt.kind === "contract") {
        if (rcpt.isProfile && !await hasExtension(ctx, chainId, to, "0xf23a6e61")) {
          throw new UpError("BAD_ARGS", `ERC-1155 transfer to Universal Profile ${to} will revert: it has no onERC1155Received LSP17 extension (ERCTokenCallbacks) registered`, {
            hint: "ask the recipient to register the ERCTokenCallbacks extension first"
          });
        }
        if (!rcpt.isProfile) warnings.push("recipient is a contract: ERC-1155 transfers revert unless it implements onERC1155Received");
      }
      const c = call(asset.address, ERC1155_ABI, "safeTransferFrom", [profile, to, id, amount, data]);
      Object.assign(details, { tokenId: id.toString(), amount: amount.toString() });
      return { calls: [c.exec], decoded: c.decoded, description: `transfer ${amount} × ${label} id ${id} from ${profile} to ${to}`, warnings, details };
    }
  }
}
async function planNativeTransfer(ctx, chainId, profile, nativeSymbol, o) {
  const to = getAddress(o.to);
  if (to.toLowerCase() === profile.toLowerCase()) throw new UpError("BAD_ARGS", "recipient is the profile itself");
  const value = parseAmount(o.amount, 18, o.raw);
  if (value === 0n) throw new UpError("BAD_ARGS", "--amount must be greater than zero");
  const bal = BigInt(await ctx.rpc.request(chainId, "eth_getBalance", [profile, "latest"]));
  if (bal < value) throw new UpError("BAD_ARGS", `insufficient ${nativeSymbol}: profile holds ${formatAmount(bal, 18)}, transfer needs ${formatAmount(value, 18)}`, { details: { balance: bal, value } });
  const rcpt = await inspectRecipient(ctx, chainId, to);
  const warnings = [];
  if (rcpt.kind === "contract" && !rcpt.isProfile) warnings.push("recipient is a contract: the transfer reverts if it does not accept native value");
  return {
    calls: [{ operation: 0, to, value, data: "0x" }],
    decoded: `native transfer of ${value} wei`,
    description: `send ${formatAmount(value, 18)} ${nativeSymbol} from ${profile} to ${to}`,
    warnings,
    details: { native: true, symbol: nativeSymbol, recipient: to, value: value.toString(), valueFormatted: formatAmount(value, 18), recipientKind: rcpt.kind }
  };
}
function unsupported(asset, mode) {
  return new UpError("BAD_ARGS", `mode "${mode}" is not available for ${asset.standard}`, {
    hint: asset.standard === "LSP7" ? "LSP7 modes: authorize, revoke, increase, decrease" : asset.standard === "LSP8" ? "LSP8 modes: authorize, revoke (per --token-id)" : asset.standard === "ERC20" ? "ERC-20 modes: authorize (approve), revoke (approve 0)" : asset.standard === "ERC721" ? "ERC-721 modes: authorize/revoke with --token-id, all/revoke-all for every token" : "ERC-1155 modes: all (setApprovalForAll true), revoke-all"
  });
}
async function planApprove(ctx, chainId, profile, asset, o) {
  const op = getAddress(o.operator);
  if (op === zeroAddress) throw new UpError("BAD_ARGS", "operator must not be the zero address");
  if (op.toLowerCase() === profile.toLowerCase()) throw new UpError("BAD_ARGS", "the profile cannot be its own operator");
  const data = o.data ?? "0x";
  const label = assetLabel(asset);
  const warnings = [...asset.warnings];
  const details = { asset: asset.address, standard: asset.standard, operator: op, mode: o.mode };
  const amountOf = () => {
    if (o.unlimited) {
      warnings.push(`UNLIMITED approval: ${op} will be able to move ALL of the profile's ${label} now and in the future, until revoked`);
      return maxUint256;
    }
    const v = parseAmount(o.amount, asset.decimals, o.raw);
    details.amount = v.toString();
    details.amountFormatted = formatAmount(v, asset.decimals);
    return v;
  };
  const opDet = await detectStandards(ctx, chainId, op);
  details.operatorKind = opDet.kind;
  const plan = (c, description) => ({ calls: [c.exec], decoded: c.decoded, description, warnings, details });
  switch (asset.standard) {
    case "LSP7": {
      if (o.mode === "authorize") {
        const amt = amountOf();
        if (amt === 0n) throw new UpError("BAD_ARGS", "use --mode revoke to remove an operator");
        warnings.push(`${op} may transfer up to ${amt === maxUint256 ? "UNLIMITED" : formatAmount(amt, asset.decimals)} ${label} out of the profile`);
        return plan(call(asset.address, LSP7_ABI(), "authorizeOperator", [op, amt, data]), `authorize ${op} as operator for ${amt === maxUint256 ? "UNLIMITED" : formatAmount(amt, asset.decimals)} ${label}`);
      }
      if (o.mode === "revoke") return plan(call(asset.address, LSP7_ABI(), "revokeOperator", [op, profile, !!o.notify, data]), `revoke operator ${op} on ${label}${o.notify ? " (notify)" : ""}`);
      if (o.mode === "increase") {
        const amt = amountOf();
        return plan(call(asset.address, LSP7_ABI(), "increaseAllowance", [op, amt, data]), `increase ${op}'s allowance on ${label} by ${formatAmount(amt, asset.decimals)}`);
      }
      if (o.mode === "decrease") {
        const amt = amountOf();
        return plan(call(asset.address, LSP7_ABI(), "decreaseAllowance", [op, profile, amt, data]), `decrease ${op}'s allowance on ${label} by ${formatAmount(amt, asset.decimals)}`);
      }
      throw unsupported(asset, o.mode);
    }
    case "LSP8": {
      const tokenId = parseLsp8TokenId(o.tokenId, asset.tokenIdFormat);
      details.tokenId = tokenId;
      if (o.mode === "authorize") {
        warnings.push(`${op} may transfer token ${formatLsp8TokenId(tokenId, asset.tokenIdFormat)} out of the profile`);
        return plan(call(asset.address, LSP8_ABI(), "authorizeOperator", [op, tokenId, data]), `authorize ${op} as operator of ${label} token ${formatLsp8TokenId(tokenId, asset.tokenIdFormat)}`);
      }
      if (o.mode === "revoke") return plan(call(asset.address, LSP8_ABI(), "revokeOperator", [op, tokenId, !!o.notify, data]), `revoke operator ${op} on ${label} token ${formatLsp8TokenId(tokenId, asset.tokenIdFormat)}`);
      throw unsupported(asset, o.mode);
    }
    case "ERC20": {
      if (o.mode === "authorize") {
        const amt = amountOf();
        const cur = await tryRead(ctx, chainId, { address: asset.address, abi: ERC20_ABI, functionName: "allowance", args: [profile, op] });
        if (cur.ok && cur.value > 0n && amt > 0n) warnings.push(`existing allowance ${formatAmount(cur.value, asset.decimals)} is replaced; some tokens (e.g. USDT) require setting it to 0 first (--mode revoke)`);
        return plan(call(asset.address, ERC20_ABI, "approve", [op, amt]), `approve ${op} to spend ${amt === maxUint256 ? "UNLIMITED" : formatAmount(amt, asset.decimals)} ${label}`);
      }
      if (o.mode === "revoke") return plan(call(asset.address, ERC20_ABI, "approve", [op, 0n]), `revoke ${op}'s allowance on ${label} (approve 0)`);
      throw unsupported(asset, o.mode);
    }
    case "ERC721": {
      if (o.mode === "authorize" || o.mode === "revoke") {
        const id = parseUintTokenId(o.tokenId);
        details.tokenId = id.toString();
        const target = o.mode === "authorize" ? op : zeroAddress;
        return plan(call(asset.address, ERC721_ABI, "approve", [target, id]), o.mode === "authorize" ? `approve ${op} for ${label} token #${id}` : `clear the approval of ${label} token #${id}`);
      }
      if (o.mode === "all") {
        warnings.push(`setApprovalForAll lets ${op} move EVERY token of ${label} the profile holds, now and in the future`);
        return plan(call(asset.address, ERC721_ABI, "setApprovalForAll", [op, true]), `approve ${op} for ALL ${label} tokens`);
      }
      if (o.mode === "revoke-all") return plan(call(asset.address, ERC721_ABI, "setApprovalForAll", [op, false]), `revoke ${op}'s approval for all ${label} tokens`);
      throw unsupported(asset, o.mode);
    }
    case "ERC1155": {
      if (o.mode === "all" || o.mode === "authorize") {
        warnings.push(`setApprovalForAll lets ${op} move EVERY token id of ${label} the profile holds (ERC-1155 has no per-id approval)`);
        return plan(call(asset.address, ERC1155_ABI, "setApprovalForAll", [op, true]), `approve ${op} for ALL ${label} token ids`);
      }
      if (o.mode === "revoke" || o.mode === "revoke-all") return plan(call(asset.address, ERC1155_ABI, "setApprovalForAll", [op, false]), `revoke ${op}'s approval for all ${label} token ids`);
      throw unsupported(asset, o.mode);
    }
  }
}

// src/tokens/holdings.ts
import { getAddress as getAddress2, pad } from "./vendor-viem.mjs";
import { encodeArrayKey } from "./vendor-erc725.mjs";
const { assetJson } = $s8;
const { httpJson } = $s2;
const { readMany, tryRead: tryRead2 } = $s4;
const { ERC725Y_GETDATA_ABI, INTERFACE_IDS } = $s1;
const { topicOf } = $s5;
const { ERC20_ABI: ERC20_ABI2, ERC721_ABI: ERC721_ABI2, LSP7_ABI: LSP7_ABI2, LSP8_ABI: LSP8_ABI2, formatAmount: formatAmount2 } = $s40;
var LSP5_ARRAY_KEY = "0x6460ee3c0aac563ccbf76d6e1d07bada78e3a9514e6382b736ed3f478ab7b90b";
var LSP5_MAP_PREFIX = "0x812c4334633eb816c80d0000";
var STD_BY_INTERFACE = /* @__PURE__ */ new Map();
for (const id of INTERFACE_IDS.LSP7DigitalAsset) STD_BY_INTERFACE.set(id, "LSP7");
for (const id of INTERFACE_IDS.LSP8IdentifiableDigitalAsset) STD_BY_INTERFACE.set(id, "LSP8");
for (const id of INTERFACE_IDS.ERC721) STD_BY_INTERFACE.set(id, "ERC721");
for (const id of INTERFACE_IDS.ERC1155) STD_BY_INTERFACE.set(id, "ERC1155");
function lsp5MapKey(asset) {
  return `${LSP5_MAP_PREFIX}${asset.slice(2).toLowerCase()}`;
}
async function readLsp5(ctx, chainId, holder, max = 200) {
  const len = await tryRead2(ctx, chainId, { address: holder, abi: ERC725Y_GETDATA_ABI, functionName: "getData", args: [LSP5_ARRAY_KEY] });
  if (!len.ok) return { supported: false, total: 0, entries: [] };
  const total = len.value === "0x" ? 0 : Number(BigInt(len.value));
  const n = Math.min(total, max);
  if (n === 0) return { supported: true, total, entries: [] };
  const items = await readMany(
    ctx,
    chainId,
    Array.from({ length: n }, (_, i) => ({ address: holder, abi: ERC725Y_GETDATA_ABI, functionName: "getData", args: [encodeArrayKey(LSP5_ARRAY_KEY, i)] }))
  );
  const assets = items.map((r) => r.ok && typeof r.value === "string" && /^0x[0-9a-fA-F]{40}$/.test(r.value) ? getAddress2(r.value) : void 0).filter((x) => !!x);
  const maps = await readMany(
    ctx,
    chainId,
    assets.map((a) => ({ address: holder, abi: ERC725Y_GETDATA_ABI, functionName: "getData", args: [lsp5MapKey(a)] }))
  );
  const entries = assets.map((asset, i) => {
    const m = maps[i];
    let lsp5;
    let standard;
    if (m.ok && typeof m.value === "string" && m.value.length === 42) {
      const interfaceId = m.value.slice(0, 10).toLowerCase();
      lsp5 = { interfaceId, index: Number(BigInt(`0x${m.value.slice(10)}`)) };
      standard = STD_BY_INTERFACE.get(interfaceId);
    }
    return { asset, standard, lsp5 };
  });
  return { supported: true, total, entries };
}
function envioEndpoint(chainId) {
  const e = assetJson("registry", "protocols.json").indexers?.envioLukso ?? {};
  if (!e.chains?.includes(chainId)) return void 0;
  return chainId === 4201 ? e.testnet : e.url;
}
var ENVIO_QUERY = `query Holdings($holder: String!, $limit: Int!, $offset: Int!) {
  Hold(where: {profile_id: {_eq: $holder}, balance: {_gt: "0"}}, limit: $limit, offset: $offset, order_by: {id: asc}) {
    asset_id baseAsset_id token_id balance updatedBlockNumber
    asset { id lsp4TokenName lsp4TokenSymbol decimals standard }
    baseAsset { id lsp4TokenName lsp4TokenSymbol decimals standard }
  }
  chain_metadata { chain_id latest_processed_block }
}`;
function envioStandard(s) {
  const v = String(s ?? "");
  if (/LSP7/i.test(v)) return "LSP7";
  if (/LSP8/i.test(v)) return "LSP8";
  return void 0;
}
async function envioHoldings(endpoint, holder, opts = {}) {
  const byAsset = /* @__PURE__ */ new Map();
  let head;
  const limit = 200;
  for (let page = 0; page < (opts.pages ?? 5); page++) {
    const r = await httpJson(endpoint, { fetch: opts.fetch, method: "POST", body: JSON.stringify({ query: ENVIO_QUERY, variables: { holder: holder.toLowerCase(), limit, offset: page * limit } }), label: "Envio indexer" });
    if (r.status !== 200 || !r.body || r.body.errors) throw new Error(`Envio: ${r.status !== 200 ? `HTTP ${r.status}` : JSON.stringify(r.body?.errors ?? "no body").slice(0, 200)}`);
    const holds = r.body.data?.Hold ?? [];
    head ??= r.body.data?.chain_metadata?.[0]?.latest_processed_block;
    for (const h of holds) {
      const assetId = h.baseAsset_id ?? h.asset_id ?? (typeof h.token_id === "string" ? h.token_id.split("-")[0] : void 0);
      if (!assetId || !/^0x[0-9a-fA-F]{40}$/.test(assetId)) continue;
      const meta = h.baseAsset ?? h.asset ?? {};
      const key = assetId.toLowerCase();
      const e = byAsset.get(key) ?? { asset: getAddress2(assetId), standard: envioStandard(meta.standard), name: meta.lsp4TokenName ?? void 0, symbol: meta.lsp4TokenSymbol ?? void 0, decimals: typeof meta.decimals === "number" ? meta.decimals : void 0 };
      const tokenId = typeof h.token_id === "string" && h.token_id.includes("-") ? h.token_id.split("-")[1] : void 0;
      if (tokenId) (e.tokenIds ??= []).push(tokenId);
      else e.balance = String(h.balance);
      byAsset.set(key, e);
    }
    if (holds.length < limit) break;
  }
  return { entries: [...byAsset.values()], head };
}
function blockscoutStandard(t) {
  switch (String(t ?? "").toUpperCase()) {
    case "ERC-20":
      return "ERC20";
    case "ERC-721":
      return "ERC721";
    case "ERC-1155":
      return "ERC1155";
    case "LSP7":
      return "LSP7";
    case "LSP8":
      return "LSP8";
    default:
      return void 0;
  }
}
function blockscoutBases(chain) {
  if (!chain) return [];
  return [...new Set(chain.explorers.filter((e) => e.family === "blockscout").map((e) => (e.apiBase ? e.apiBase.replace(/\/api\/?$/, "") : e.url).replace(/\/+$/, "")))];
}
async function blockscoutHoldings(base, holder, opts = {}) {
  const byAsset = /* @__PURE__ */ new Map();
  let query = "";
  for (let page = 0; page < (opts.pages ?? 4); page++) {
    const r = await httpJson(`${base}/api/v2/addresses/${holder}/tokens${query}`, { fetch: opts.fetch, label: `blockscout:${new URL(base).host}` });
    if (r.status === 404) break;
    if (r.status !== 200 || !Array.isArray(r.body?.items)) throw new Error(`Blockscout: HTTP ${r.status}`);
    for (const it of r.body.items) {
      const addr = it?.token?.address_hash ?? it?.token?.address;
      if (typeof addr !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
      const key = addr.toLowerCase();
      const dec = it.token.decimals !== null && it.token.decimals !== void 0 && /^\d+$/.test(String(it.token.decimals)) ? Number(it.token.decimals) : void 0;
      const e = byAsset.get(key) ?? { asset: getAddress2(addr), standard: blockscoutStandard(it.token.type), name: it.token.name ?? void 0, symbol: it.token.symbol ?? void 0, decimals: dec };
      if (it.token_id !== null && it.token_id !== void 0) (e.tokenIds ??= []).push(String(it.token_id));
      else if (it.value !== void 0 && it.value !== null) e.balance = String(it.value);
      byAsset.set(key, e);
    }
    const next = r.body.next_page_params;
    if (!next || typeof next !== "object") break;
    query = "?" + new URLSearchParams(Object.entries(next).map(([k, v]) => [k, String(v)])).toString();
  }
  return [...byAsset.values()];
}
function transferEvents() {
  const pick = (abi, std) => abi.filter((x) => x.type === "event" && x.name === "Transfer").map((ev) => {
    const indexed = ev.inputs.filter((i) => i.indexed);
    const toIdx = indexed.findIndex((i) => i.name === "to" || i.name === "recipient");
    return { std, topic0: topicOf(ev), toTopic: toIdx + 1, topicCount: indexed.length + 1 };
  }).filter((x) => x.toTopic > 0);
  const erc = [
    { std: "ERC20", topic0: topicOf(ERC20_TRANSFER), toTopic: 2, topicCount: 3 },
    { std: "ERC721", topic0: topicOf(ERC20_TRANSFER), toTopic: 2, topicCount: 4 }
  ];
  return [...erc, ...pick(LSP7_ABI2(), "LSP7"), ...pick(LSP8_ABI2(), "LSP8")];
}
var ERC20_TRANSFER = {
  type: "event",
  name: "Transfer",
  inputs: [
    { name: "from", type: "address", indexed: true },
    { name: "to", type: "address", indexed: true },
    { name: "value", type: "uint256", indexed: false }
  ]
};
async function logScanHoldings(ctx, chainId, holder, blocks) {
  const latest = Number(BigInt(await ctx.rpc.request(chainId, "eth_blockNumber", [])));
  const fromBlock = Math.max(0, latest - Math.max(1, blocks) + 1);
  const holderTopic = pad(holder.toLowerCase(), { size: 32 });
  const evs = transferEvents();
  const byAsset = /* @__PURE__ */ new Map();
  const errors = [];
  const CHUNK = 2e3;
  const queries = [...new Map(evs.map((e) => [`${e.topic0}:${e.toTopic}`, e])).values()];
  for (const q of queries) {
    for (let start = fromBlock; start <= latest; start += CHUNK) {
      const end = Math.min(latest, start + CHUNK - 1);
      const topics = [q.topic0];
      for (let i = 1; i < q.toTopic; i++) topics.push(null);
      topics.push(holderTopic);
      let logs = [];
      try {
        logs = await ctx.rpc.request(chainId, "eth_getLogs", [{ fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}`, topics }]);
      } catch (e) {
        errors.push(`blocks ${start}-${end}: ${e.message}`);
        continue;
      }
      for (const l of logs ?? []) {
        const match = evs.find((e) => e.topic0 === l.topics[0]?.toLowerCase() && e.toTopic === q.toTopic && e.topicCount === l.topics.length);
        if (!match || !/^0x[0-9a-fA-F]{40}$/.test(l.address)) continue;
        const key = l.address.toLowerCase();
        if (!byAsset.has(key)) byAsset.set(key, { asset: getAddress2(l.address), standard: match.std });
      }
    }
  }
  return { entries: [...byAsset.values()], fromBlock, toBlock: latest, errors };
}
async function verifyBalances(ctx, chainId, holder, entries, max = 100) {
  const todo = entries.filter((e) => e.standard && e.standard !== "ERC1155").slice(0, max);
  const reqs = todo.map((e) => ({ address: e.asset, abi: e.standard === "LSP7" ? LSP7_ABI2() : e.standard === "LSP8" ? LSP8_ABI2() : e.standard === "ERC721" ? ERC721_ABI2 : ERC20_ABI2, functionName: "balanceOf", args: [holder] }));
  const res = await readMany(ctx, chainId, reqs);
  const decimalsNeeded = todo.filter((e) => (e.standard === "LSP7" || e.standard === "ERC20") && e.decimals === void 0);
  const decs = await readMany(ctx, chainId, decimalsNeeded.map((e) => ({ address: e.asset, abi: ERC20_ABI2, functionName: "decimals" })));
  decimalsNeeded.forEach((e, i) => {
    if (decs[i].ok) e.decimals = Number(decs[i].value);
  });
  const lsp8 = todo.filter((e) => e.standard === "LSP8");
  const ids = await readMany(ctx, chainId, lsp8.map((e) => ({ address: e.asset, abi: LSP8_ABI2(), functionName: "tokenIdsOf", args: [holder] })));
  lsp8.forEach((e, i) => {
    if (ids[i].ok) e.tokenIds = ids[i].value.slice(0, 100).map(String);
  });
  todo.forEach((e, i) => {
    const r = res[i];
    if (!r.ok) {
      e.flags.push("balance-unreadable");
      return;
    }
    const v = BigInt(r.value);
    e.balance = v.toString();
    e.verifiedOnchain = true;
    if (e.decimals !== void 0 && (e.standard === "LSP7" || e.standard === "ERC20")) e.balanceFormatted = formatAmount2(v, e.decimals);
    if (v === 0n) e.flags.push("zero-balance-now");
  });
}
function mergeEntries(lists) {
  const map = /* @__PURE__ */ new Map();
  for (const { source, entries } of lists) {
    for (const e of entries) {
      const key = e.asset.toLowerCase();
      const cur = map.get(key);
      if (!cur) {
        map.set(key, { ...e, sources: [source], verifiedOnchain: false, flags: [] });
        continue;
      }
      if (!cur.sources.includes(source)) cur.sources.push(source);
      cur.standard ??= e.standard;
      cur.name ??= e.name;
      cur.symbol ??= e.symbol;
      cur.decimals ??= e.decimals;
      cur.lsp5 ??= e.lsp5;
      cur.balance ??= e.balance;
      if (e.tokenIds?.length) cur.tokenIds = [.../* @__PURE__ */ new Set([...cur.tokenIds ?? [], ...e.tokenIds])];
    }
  }
  return [...map.values()];
}
export {
  blockscoutBases,
  blockscoutHoldings,
  envioEndpoint,
  envioHoldings,
  logScanHoldings,
  mergeEntries,
  planApprove,
  planNativeTransfer,
  planTransfer,
  readLsp5,
  verifyBalances
};
