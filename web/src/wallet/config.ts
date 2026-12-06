import { createConfig, http } from "wagmi";
import { mainnet } from "wagmi/chains";
import { injected } from "wagmi/connectors";

/**
 * The wallet only signs a message (EIP-191 personal_sign), which needs no
 * network: nothing here reads a chain or asks the wallet to switch one.
 * MetaMask and other browser wallets are found through EIP-6963.
 */
export const wagmiConfig = createConfig({
  chains: [mainnet],
  connectors: [injected()],
  transports: { [mainnet.id]: http() },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
