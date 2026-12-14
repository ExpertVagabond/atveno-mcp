import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { RpcClient } from "../rpc.js";
import { type Register, atv } from "../util.js";
import { type TxArgs, buildTx, txInput } from "./build.js";

// Only registered when ATVENO_PRIVATE_KEY is set. Signs for chain 20261117 only, after checking the RPC agrees.
export function registerWalletTools(register: Register, rpc: RpcClient, privateKey: string) {
  const account = privateKeyToAccount((privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`) as Hex);
  let chainChecked = false;

  const assertTestnet = async () => {
    if (chainChecked) return;
    const id = Number(await rpc.call<string>("eth_chainId"));
    if (id !== rpc.net.chainId) throw new Error(`RPC reports chain ${id}, not Atveno Testnet ${rpc.net.chainId}. Refusing to sign.`);
    chainChecked = true;
  };

  register(
    "wallet_address",
    "Address and balance of the server's testnet wallet (set via ATVENO_PRIVATE_KEY).",
    {},
    async () => {
      const wei = await rpc.call<string>("eth_getBalance", [account.address, "latest"]);
      return { address: account.address, balance: atv(wei), faucet: rpc.net.faucetUrl };
    },
  );

  const { from: _from, ...sendShape } = txInput;
  register(
    "send_transaction",
    "Build, sign with the server's testnet wallet, and broadcast. Omit `to` to deploy (data = initcode). Refuses on post-London initcode or a balance that cannot cover max cost. Returns the hash; follow with wait_for_transaction.",
    sendShape,
    async (a: Omit<TxArgs, "from">) => {
      await assertTestnet();
      const { tx, maxCost, warnings } = await buildTx(rpc, { ...a, from: account.address });
      const blocking = warnings.filter((w) => /post-London|below the max cost/.test(w));
      if (blocking.length) throw new Error(`Not sent: ${blocking.join(" ")}`);
      const signed = await account.signTransaction(tx);
      const hash = await rpc.call<string>("eth_sendRawTransaction", [signed]);
      return { hash, from: account.address, to: tx.to ?? null, nonce: tx.nonce, max_cost: atv(maxCost), warnings };
    },
  );
}
