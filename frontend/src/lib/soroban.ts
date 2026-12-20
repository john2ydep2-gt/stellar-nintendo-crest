import {
  Contract,
  Networks,
  TransactionBuilder,
  BASE_FEE,
  Address,
  xdr,
  scValToNative,
  nativeToScVal,
  rpc,
} from "@stellar/stellar-sdk";
import { signTransaction } from "@stellar/freighter-api";
import { CONTRACT_ADDRESS, RPC_URL, NETWORK_PASSPHRASE } from "./constants";

const server = new rpc.Server(RPC_URL);

export type TxStage =
  | "idle"
  | "simulating"
  | "building"
  | "signing"
  | "submitting"
  | "confirmed"
  | "failed";

export interface PlaceBetParams {
  marketId: number;
  outcome: number;
  amount: string;
  publicKey: string;
  onStageChange?: (stage: TxStage) => void;
}

export interface PlaceBetResult {
  success: boolean;
  txHash?: string;
  error?: string;
}

export async function placeBet({
  marketId,
  outcome,
  amount,
  publicKey,
  onStageChange,
}: PlaceBetParams): Promise<PlaceBetResult> {
  const setStage = (stage: TxStage) => onStageChange?.(stage);

  try {
    setStage("simulating");

    const contract = new Contract(CONTRACT_ADDRESS);
    const sourceAccount = await server.getAccount(publicKey);

    const tx = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        contract.call(
          "place_bet",
          nativeToScVal(marketId, { type: "u32" }),
          nativeToScVal(outcome, { type: "u32" }),
          nativeToScVal(BigInt(amount), { type: "i128" }),
          Address.fromString(publicKey).toScVal()
        )
      )
      .setTimeout(30)
      .build();

    const simResult = await server.simulateTransaction(tx);

    if (rpc.Api.isSimulationError(simResult)) {
      setStage("failed");
      return { success: false, error: simResult.error };
    }

    setStage("building");

    const preparedTx = rpc.assembleTransaction(tx, simResult).build();

    setStage("signing");

    const signed = await signTransaction(preparedTx.toXDR(), {
      networkPassphrase: NETWORK_PASSPHRASE,
    });

    if (!signed || signed.error) {
      setStage("failed");
      return { success: false, error: signed?.error ?? "Signing rejected" };
    }

    setStage("submitting");

    const signedTx = TransactionBuilder.fromXDR(
      signed.signedTxXdr,
      NETWORK_PASSPHRASE
    );

    const sendResult = await server.sendTransaction(signedTx);

    if (sendResult.status === "ERROR") {
      setStage("failed");
      return { success: false, error: "Transaction submission failed" };
    }

    const txHash = sendResult.hash;

    let status = sendResult.status;
    while (status === "PENDING" || status === "NOT_FOUND") {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const txResult = await server.getTransaction(txHash);
      status = txResult.status;
      if (status === "SUCCESS") {
        setStage("confirmed");
        return { success: true, txHash };
      }
      if (status === "FAILED") {
        setStage("failed");
        return { success: false, error: "Transaction failed" };
      }
    }

    setStage("failed");
    return { success: false, error: "Transaction did not confirm" };
  } catch (err) {
    setStage("failed");
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

export async function getMarketData(marketId: number) {
  const contract = new Contract(CONTRACT_ADDRESS);
  const tx = new TransactionBuilder(
    await server.getAccount(CONTRACT_ADDRESS),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    }
  )
    .addOperation(
      contract.call("get_market", nativeToScVal(marketId, { type: "u32" }))
    )
    .setTimeout(30)
    .build();

  const simResult = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simResult)) {
    throw new Error(simResult.error);
  }

  const result = simResult.result;
  if (!result) {
    throw new Error("No result from simulation");
  }

  return scValToNative(result.retval);
}

export async function getMarketCount(): Promise<number> {
  const contract = new Contract(CONTRACT_ADDRESS);
  const tx = new TransactionBuilder(
    await server.getAccount(CONTRACT_ADDRESS),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    }
  )
    .addOperation(contract.call("get_market_count"))
    .setTimeout(30)
    .build();

  const simResult = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simResult)) {
    throw new Error(simResult.error);
  }

  const result = simResult.result;
  if (!result) {
    throw new Error("No result from simulation");
  }

  return Number(scValToNative(result.retval));
}

export { Networks, xdr };
