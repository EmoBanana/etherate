import {
  ABIS,
  ALL_ERROR_ABI,
  assertInnerSuccess,
  assertOwnedAccount,
  BasicFactory,
  basicFactorySendGasLimit,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  EngineBlox,
  explainError,
  GAS_ENVELOPE,
  getBitValue,
  getOfficialAddress,
  getOfficialBasicMint,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  GUARD_CONTROLLER_OPERATION_TYPES as GC_OP,
  GuardConfigActionType,
  GuardController,
  guardConfigBatchExecutionParams,
  MetaTransactionSigner,
  metaTxDeadlineFor,
  resolveOfficialNetwork,
  RoleConfigActionType,
  roleConfigBatchExecutionParams,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC_SEL,
  RUNTIME_RBAC_OPERATION_TYPES as RBAC_OP,
  RuntimeRBAC,
  TxAction,
  type GuardConfigAction,
  type MetaTransaction,
  type MetaTxTypedData,
  type OfficialAddressesFile,
  type ResolvedOfficialNetwork,
  type RoleConfigAction,
} from "@bloxchain/sdk";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createPublicClient, createWalletClient, defineChain, encodeAbiParameters, http, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as viemChains from "viem/chains";

const requireJson = createRequire(import.meta.url);

/** The official Bloxchain address book shipped with @bloxchain/contracts. */
export function officialAddresses(): OfficialAddressesFile {
  return JSON.parse(readFileSync(requireJson.resolve("@bloxchain/contracts/official-deployed-addresses.json"), "utf8")) as OfficialAddressesFile;
}

export interface TreasuryOptions {
  /** Network key or chain id from the official address book, e.g. "base-sepolia" or 84532. */
  chain: string | number;
  rpcUrl: string;
  /**
   * Signs meta-transactions; owns the account. Testnet only. Needed to provision;
   * without it, payouts are signed in the owner's own wallet (see prepareTransfer).
   */
  ownerKey?: Hex;
  /** The owner's address, when the server doesn't hold the owner's key. */
  ownerAddress?: Address;
  /** Executes meta-transactions and pays gas: the agent. */
  broadcasterKey: Hex;
  recovery?: Address;
  /** The one ERC-20 the treasury may pay out in. */
  token: Address;
  /** Use this existing account instead of the deterministic one. */
  account?: Address;
  index?: bigint;
  timeLockSec?: bigint;
}

export interface TransferOutcome {
  ok: boolean;
  label: string;
  hash?: Hex;
  link?: string;
  /** The protocol's own name for a refusal, e.g. TargetNotWhitelisted or SignerNotAuthorized. */
  reason?: string;
  detail?: string;
}

const ROLE_GRANTS = () => {
  const handler = [GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR];
  return [
    { role: "OWNER_ROLE", hash: EngineBlox.OWNER_ROLE, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE], handler, label: "owner may sign a payout" },
    { role: "BROADCASTER_ROLE", hash: EngineBlox.BROADCASTER_ROLE, actions: [TxAction.EXECUTE_META_REQUEST_AND_APPROVE], handler, label: "agent may execute a signed payout" },
  ];
};

function chainFor(network: ResolvedOfficialNetwork, rpcUrl: string): Chain {
  const known = Object.values(viemChains).find((c) => typeof c === "object" && c && "id" in c && (c as Chain).id === network.chainId) as Chain | undefined;
  if (known) return { ...known, rpcUrls: { default: { http: [rpcUrl] } } } as Chain;
  return defineChain({ id: network.chainId, name: network.network, nativeCurrency: { decimals: 18, name: "Ether", symbol: "ETH" }, rpcUrls: { default: { http: [rpcUrl] } } });
}

/**
 * Etherate's treasury as a Bloxchain BasicAccount: the owner signs once per
 * payout, the agent executes, and the account itself refuses anything outside
 * its policy. Its policy is one token for `transfer(address,uint256)`, the
 * owner's signature to request, and the agent's role to execute.
 */
export class BloxTreasury {
  readonly network: ResolvedOfficialNetwork;
  readonly chain: Chain;
  readonly client: PublicClient;
  readonly owner: Address;
  readonly broadcaster: Address;
  account?: Address;
  private ownerWallet?: WalletClient;
  private broadcasterWallet: WalletClient;

  constructor(private opts: TreasuryOptions) {
    this.network = resolveOfficialNetwork(officialAddresses(), typeof opts.chain === "string" && /^\d+$/.test(opts.chain) ? Number(opts.chain) : opts.chain);
    this.chain = chainFor(this.network, opts.rpcUrl);
    const transport = http(opts.rpcUrl);
    this.client = createPublicClient({ chain: this.chain, transport }) as PublicClient;
    const owner = opts.ownerKey ? privateKeyToAccount(opts.ownerKey) : undefined;
    const broadcaster = privateKeyToAccount(opts.broadcasterKey);
    const ownerAddress = owner?.address ?? opts.ownerAddress;
    if (!ownerAddress) throw new Error("the treasury needs the owner's key (BLOX_OWNER_KEY) or address (BLOX_OWNER_ADDRESS)");
    this.owner = ownerAddress;
    this.broadcaster = broadcaster.address;
    if (owner) this.ownerWallet = createWalletClient({ account: owner, chain: this.chain, transport }) as WalletClient;
    this.broadcasterWallet = createWalletClient({ account: broadcaster, chain: this.chain, transport }) as WalletClient;
    this.account = opts.account;
  }

  /** Does this server hold the owner's key? Without it, the owner signs in their own wallet. */
  get holdsOwnerKey(): boolean {
    return Boolean(this.opts.ownerKey);
  }

  private ownerKey(): Hex {
    if (!this.opts.ownerKey) throw new Error("this needs the owner's key (BLOX_OWNER_KEY); payouts can be signed in the owner's wallet instead");
    return this.opts.ownerKey;
  }

  private ownerWalletClient(): WalletClient {
    if (!this.ownerWallet) throw new Error("minting the account needs the owner's key (BLOX_OWNER_KEY)");
    return this.ownerWallet;
  }

  explorer(kind: "tx" | "address", value: string): string {
    const base = (this.network.explorer ?? "").replace(/\/$/, "");
    return base ? `${base}/${kind}/${value}` : value;
  }

  private need(): Address {
    if (!this.account) throw new Error("no treasury account yet: run provision first");
    return this.account;
  }

  /** Lock 1: the deterministic BasicAccount for the owner, minted (and initialized) if it does not exist. */
  async findOrMint(log: (line: string) => void = () => undefined): Promise<Address> {
    if (this.opts.account) {
      this.account = await assertOwnedAccount(this.client, this.opts.account, this.owner);
      log(`account ${this.account} is owned by ${this.owner}`);
      return this.account;
    }
    const { factory: factoryAddress, implementation } = getOfficialBasicMint(this.network);
    const factory = new BasicFactory(this.client, this.ownerWalletClient(), factoryAddress, this.chain, basicFactorySendGasLimit(this.network));
    const pinned = await factory.implementation();
    if (pinned.toLowerCase() !== implementation.toLowerCase()) throw new Error(`BasicFactory pins ${pinned}, not the official BasicAccount ${implementation}`);
    const index = this.opts.index ?? 0n;
    const predicted = BasicFactory.computeCloneAddress(factoryAddress, pinned, { deployer: this.owner, initialOwner: this.owner, index });
    if (await factory.isClone(predicted)) {
      this.account = await assertOwnedAccount(this.client, predicted, this.owner);
      log(`account ${this.account} already exists (index ${index})`);
      return this.account;
    }
    log(`minting a BasicAccount for ${this.owner} at index ${index} …`);
    const result = await factory.cloneBloxDeterministic(
      { initialOwner: this.owner, broadcaster: this.broadcaster, recovery: this.opts.recovery ?? this.owner, timeLockPeriodSec: this.opts.timeLockSec ?? 86_400n, index },
      { from: this.owner, gas: basicFactorySendGasLimit(this.network), simulationMode: "warn-only" },
    );
    const receipt = await result.wait();
    const cloned = factory.cloneAddressFromReceipt(receipt);
    if (!cloned) throw new Error(`mint ${result.hash} carried no BloxCloned log`);
    this.account = cloned;
    log(`minted ${cloned}: ${this.explorer("tx", result.hash)}`);
    return cloned;
  }

  /** Owner signs a config batch; the agent executes it. */
  private async signBatch(batch: { handlerSelector: Hex; operationType: Hex; executionSelector: Hex; executionParams: Hex; gasLimit: bigint }): Promise<MetaTransaction> {
    const account = this.need();
    const signer = new MetaTransactionSigner(this.client, undefined, account, this.chain);
    const base = new GuardController(this.client, undefined, account, this.chain);
    const metaTxParams = await base.createMetaTxParams(account, batch.handlerSelector, TxAction.SIGN_META_REQUEST_AND_APPROVE, await metaTxDeadlineFor(this.client, 3600), 0n, this.owner);
    const unsigned = await signer.createUnsignedMetaTransactionForNew(
      { requester: this.owner, target: account, value: 0n, gasLimit: batch.gasLimit, operationType: batch.operationType, executionSelector: batch.executionSelector, executionParams: batch.executionParams },
      metaTxParams,
    );
    return signer.signMetaTransaction(unsigned, this.owner, this.ownerKey());
  }

  /** Lock 2: only the treasury token is whitelisted for transfer(address,uint256). */
  async ensureWhitelist(log: (line: string) => void = () => undefined): Promise<void> {
    const account = this.need();
    const selector = EngineBlox.ERC20_TRANSFER_SELECTOR;
    const reader = new GuardController(this.client, this.broadcasterWallet, account, this.chain);
    const current = await reader.getFunctionWhitelistTargets(selector).catch(() => [] as Address[]);
    if (current.some((t) => t.toLowerCase() === this.opts.token.toLowerCase())) {
      log(`token ${this.opts.token} already whitelisted for transfer`);
      return;
    }
    const defs = getOfficialAddress(this.network, "GuardControllerDefinitions");
    const actions: GuardConfigAction[] = [{ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(this.client, defs, selector, this.opts.token) }];
    const signed = await this.signBatch({
      handlerSelector: GC_SEL.GUARD_CONFIG_BATCH_META_SELECTOR,
      operationType: GC_OP.CONTROLLER_CONFIG_BATCH,
      executionSelector: GC_SEL.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
      executionParams: guardConfigBatchExecutionParams(this.client, defs, actions),
      gasLimit: GAS_ENVELOPE.guardConfigBatch,
    });
    const gc = new GuardController(this.client, this.broadcasterWallet, account, this.chain);
    const result = await gc.guardConfigBatchRequestAndApprove(signed, { from: this.broadcaster, gas: GAS_ENVELOPE.guardConfigBatch, simulationMode: "warn-only" });
    assertInnerSuccess(await result.wait());
    log(`whitelisted ${this.opts.token} for transfer: ${this.explorer("tx", result.hash)}`);
  }

  /** Lock 3: the owner may sign a payout and the agent may execute it; neither alone can. */
  async ensureRoles(log: (line: string) => void = () => undefined): Promise<void> {
    const account = this.need();
    const selector = EngineBlox.ERC20_TRANSFER_SELECTOR;
    const reader = new RuntimeRBAC(this.client, this.broadcasterWallet, account, this.chain);
    const defs = getOfficialAddress(this.network, "RuntimeRBACDefinitions");
    const actions: RoleConfigAction[] = [];
    for (const g of ROLE_GRANTS()) {
      const bitmap = getBitValue(createBitmapFromActions(g.actions));
      const rows = (await reader.getActiveRolePermissions(g.hash).catch(() => [])) as { functionSelector?: string; grantedActionsBitmap?: number | bigint }[];
      const row = rows.find((r) => r.functionSelector?.toLowerCase() === selector.toLowerCase());
      if (row && Number(row.grantedActionsBitmap) === bitmap) {
        log(`${g.role}: ${g.label} (already granted)`);
        continue;
      }
      if (row) {
        throw new Error(`${g.role} already holds a different grant on transfer (bitmap ${String(row.grantedActionsBitmap)}); fix it with the Bloxchain provisioner first`);
      }
      actions.push({
        actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
        data: encodeAddFunctionToRole(this.client, defs, g.hash, { functionSelector: selector, grantedActionsBitmap: bitmap, handlerForSelectors: g.handler }),
      });
      log(`${g.role}: ${g.label} (granting)`);
    }
    if (actions.length === 0) return;
    const signed = await this.signBatch({
      handlerSelector: RBAC_SEL.ROLE_CONFIG_BATCH_META_SELECTOR,
      operationType: RBAC_OP.ROLE_CONFIG_BATCH,
      executionSelector: RBAC_SEL.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
      executionParams: roleConfigBatchExecutionParams(this.client, defs, actions),
      gasLimit: GAS_ENVELOPE.roleConfigBatch,
    });
    const rbac = new RuntimeRBAC(this.client, this.broadcasterWallet, account, this.chain);
    const result = await rbac.roleConfigBatchRequestAndApprove(signed, { from: this.broadcaster, gas: GAS_ENVELOPE.roleConfigBatch, simulationMode: "warn-only" });
    assertInnerSuccess(await result.wait());
    log(`granted ${actions.length} role permission(s): ${this.explorer("tx", result.hash)}`);
  }

  /** All three locks, idempotent: a repeat run sends nothing. */
  async provision(log: (line: string) => void = () => undefined): Promise<Address> {
    const account = await this.findOrMint(log);
    await this.ensureWhitelist(log);
    await this.ensureRoles(log);
    return account;
  }

  /**
   * A payout for `signer` to sign: the unsigned meta-transaction, and its EIP-712
   * payload for a wallet (eth_signTypedData_v4).
   */
  async prepareTransfer(args: { token: Address; to: Address; amount: bigint; signer: Address }): Promise<{ unsigned: MetaTransaction; typedData: MetaTxTypedData }> {
    const account = this.need();
    const selector = EngineBlox.ERC20_TRANSFER_SELECTOR;
    const gc = new GuardController(this.client, this.broadcasterWallet, account, this.chain);
    const schema = await gc.getFunctionSchema(selector);
    const signer = new MetaTransactionSigner(this.client, undefined, account, this.chain);
    const metaTxParams = await gc.createMetaTxParams(account, GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, await metaTxDeadlineFor(this.client, 3600), 0n, args.signer);
    const unsigned = await signer.createUnsignedMetaTransactionForNew(
      {
        requester: args.signer,
        target: args.token,
        value: 0n,
        gasLimit: 200_000n,
        operationType: schema.operationType as Hex,
        executionSelector: selector,
        executionParams: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [args.to, args.amount]),
      },
      metaTxParams,
    );
    return { unsigned, typedData: await signer.buildTypedData(unsigned) };
  }

  /** A payout signed in a wallet: attach the signature and send it. The account decides. */
  async executeSigned(unsigned: MetaTransaction, signature: Hex, label: string): Promise<TransferOutcome> {
    const signer = new MetaTransactionSigner(this.client, undefined, this.need(), this.chain);
    const signed = await signer.createSignedMetaTransactionWithSignature(unsigned, signature);
    return this.send(signed, label);
  }

  /**
   * A payout through the account, signed here: `signer` signs the request with
   * the key this server holds, the agent executes it. The account decides.
   */
  async transfer(args: { token: Address; to: Address; amount: bigint; signer: "owner" | "agent"; label: string }): Promise<TransferOutcome> {
    const signerAddr = args.signer === "owner" ? this.owner : this.broadcaster;
    const signerKey = args.signer === "owner" ? this.ownerKey() : this.opts.broadcasterKey;
    const { unsigned } = await this.prepareTransfer({ token: args.token, to: args.to, amount: args.amount, signer: signerAddr });
    const signer = new MetaTransactionSigner(this.client, undefined, this.need(), this.chain);
    const signed = await signer.signMetaTransaction(unsigned, signerAddr, signerKey);
    return this.send(signed, args.label);
  }

  /** Send a signed payout. A refusal is sent anyway (simulation off), so the refusal itself is on-chain and linkable. */
  private async send(signed: MetaTransaction, label: string): Promise<TransferOutcome> {
    const account = this.need();
    const gc = new GuardController(this.client, this.broadcasterWallet, account, this.chain);
    let reason: string | undefined;
    let detail: string | undefined;
    try {
      // Ask the account first, so a refusal comes back with the protocol's own reason.
      await this.client.simulateContract({
        account: this.broadcaster,
        address: account,
        abi: [...(ABIS.GuardController as readonly unknown[]), ...(ALL_ERROR_ABI as readonly unknown[])] as never,
        functionName: "requestAndApproveExecution" as never,
        args: [signed] as never,
      });
    } catch (err) {
      const e = explainError(err);
      reason = e.errorName;
      detail = e.message;
    }
    try {
      const result = await gc.requestAndApproveExecution(signed, { from: this.broadcaster, gas: 1_000_000n, simulationMode: "skip" });
      const receipt = await result.wait();
      const link = this.explorer("tx", result.hash);
      if (receipt.status !== "success") return { ok: false, label, hash: result.hash, link, reason: reason ?? "reverted", detail };
      try {
        assertInnerSuccess(receipt);
        return { ok: true, label, hash: result.hash, link };
      } catch (inner) {
        const e = explainError(inner);
        return { ok: false, label, hash: result.hash, link, reason: reason ?? e.errorName, detail: detail ?? e.message };
      }
    } catch (err) {
      const e = explainError(err);
      return { ok: false, label, reason: reason ?? e.errorName, detail: detail ?? e.message };
    }
  }
}
