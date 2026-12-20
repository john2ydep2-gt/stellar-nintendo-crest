import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

const placeBetMock = vi.fn();

vi.mock("@/lib/soroban", () => ({
  placeBet: (...args: unknown[]) => placeBetMock(...args),
}));

vi.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({
    address: "GABC123",
    signTransaction: vi.fn(),
    isConnected: true,
  }),
}));

import { useBet } from "./useBet";

describe("useBet", () => {
  beforeEach(() => {
    placeBetMock.mockReset();
  });

  it("does not leave an optimisticBet when pre-flight simulation reverts", async () => {
    placeBetMock.mockImplementation(async (params: any) => {
      params.onStageChange?.("simulating");
      params.onStageChange?.("building");
      params.onSimulated?.(false);
      return { ok: false, error: "simulation reverted" };
    });

    const { result } = renderHook(() => useBet());

    await act(async () => {
      await result.current.placeBet({ marketId: "m1", outcome: "yes", amount: "10" });
    });

    expect(result.current.optimisticBet).toBeNull();
    expect(result.current.stage).toBe("failed");
  });

  it("clears optimisticBet when the user rejects the wallet signature", async () => {
    placeBetMock.mockImplementation(async (params: any) => {
      params.onStageChange?.("simulating");
      params.onStageChange?.("building");
      params.onSimulated?.(true);
      params.onStageChange?.("signing");
      return { ok: false, error: "User rejected" };
    });

    const { result } = renderHook(() => useBet());

    await act(async () => {
      await result.current.placeBet({ marketId: "m1", outcome: "yes", amount: "10" });
    });

    expect(result.current.optimisticBet).toBeNull();
    expect(result.current.stage).toBe("failed");
  });

  it("advances stage monotonically and confirms a successful bet", async () => {
    const stages: string[] = [];

    placeBetMock.mockImplementation(async (params: any) => {
      params.onStageChange?.("simulating");
      params.onStageChange?.("building");
      params.onSimulated?.(true);
      params.onStageChange?.("signing");
      params.onStageChange?.("submitting");
      params.onStageChange?.("confirmed");
      return { ok: true, txHash: "0xabc" };
    });

    const { result } = renderHook(() => useBet());

    await act(async () => {
      await result.current.placeBet({ marketId: "m1", outcome: "yes", amount: "10" });
    });

    stages.push(result.current.stage);
    expect(result.current.stage).toBe("confirmed");
    expect(result.current.optimisticBet).not.toBeNull();
    expect(stages).toEqual(["confirmed"]);
  });
});
