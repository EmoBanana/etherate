import { createBitmapFromActions, EngineBlox, getBitValue, TxAction } from "@bloxchain/sdk";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { BloxTreasury, officialAddresses } from "../src/blox/treasury.js";

describe("Bloxchain treasury", () => {
  it("uses the official 2.0 address book and resolves Base Sepolia without a network call", () => {
    const file = officialAddresses();
    expect(Object.keys(file.networks)).toContain("base-sepolia");
    const t = new BloxTreasury({
      chain: "base-sepolia",
      rpcUrl: "http://rpc.invalid",
      ownerKey: generatePrivateKey(),
      broadcasterKey: generatePrivateKey(),
      token: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    });
    expect(t.network.chainId).toBe(84532);
    expect(t.chain.id).toBe(84532);
    expect(t.explorer("tx", "0xabc")).toBe("https://sepolia.basescan.org/tx/0xabc");
    expect(t.owner).not.toBe(t.broadcaster);
    // The same network by chain id.
    expect(new BloxTreasury({ chain: "84532", rpcUrl: "http://rpc.invalid", ownerKey: generatePrivateKey(), broadcasterKey: generatePrivateKey(), token: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }).network.network).toBe("base-sepolia");
  });

  it("splits a payout between two roles: the owner signs, the agent executes", () => {
    // One grant may not hold both halves (ConflictingMetaTxPermissions), so they are two bitmaps.
    const sign = getBitValue(createBitmapFromActions([TxAction.SIGN_META_REQUEST_AND_APPROVE]));
    const execute = getBitValue(createBitmapFromActions([TxAction.EXECUTE_META_REQUEST_AND_APPROVE]));
    expect(sign).toBe(1 << TxAction.SIGN_META_REQUEST_AND_APPROVE);
    expect(execute).toBe(1 << TxAction.EXECUTE_META_REQUEST_AND_APPROVE);
    expect(EngineBlox.ERC20_TRANSFER_SELECTOR).toBe("0xa9059cbb");
  });
});
