"use client";

import React, { useState, useMemo, useEffect } from "react";
import { FiAlertCircle } from "react-icons/fi";
import type { Market, Bet } from "@/types";
import { useWallet } from "@/hooks/useWallet";
import { useBet, type TxStage } from "@/hooks/useBet";
import { useToast } from "@/hooks/useToast";
import { calculatePayout, calculateOdds } from "@/utils/helpers";
import {
  WIN_POINTS,
  LOSE_POINTS,
  WIN_TOKENS,
  LOSE_TOKENS,
  TOTAL_FEE_BPS,
} from "@/config/network";
import TxProgress from "@/components/ui/TxProgress";
import ShareBetButton from "@/components/social/ShareBetButton";
import { finalizeMarket } from "@/services/market";

const QUICK_AMOUNTS = [1, 5, 10, 50, 100];
const SLIPPAGE_OPTIONS = [1, 5, 10] as const;

// Matches MAX_SLIPPAGE_BPS in contracts/prediction_market/src/lib.rs.
const MAX_SLIPPAGE_BPS = 5000;
const MIN_SLIPPAGE_BPS = 1;

// Stellar accounts must keep a minimum balance locked (base reserve + per-entry
// reserve) that can never be spent, plus a little headroom for the network fee
// on the bet transaction itself. Betting the *entire* wallet balance traps the
// XLM transfer with "resulting balance is not within the allowed range"
// (Error(Contract, #10)). We reserve a safe buffer so the spendable amount is
// always transferable. ~1 XLM base reserve + entry reserves + fee headroom.
const RESERVE_BUFFER_XLM = 1.2;

interface BettingPanelProps {
  market: Market;
  userBet: Bet | null;
  balance: number;
  onSuccess?: () => void;
}

function stageTxStep(stage: TxStage): "building" | "signing" | "submitting" | "confirmed" | "failed" {
  if (stage === "idle" || stage === "simulating") return "building";
  return stage;
}

export default function BettingPanel({
  market,
  userBet,
  balance,
  onSuccess,
}: BettingPanelProps) {
  const { publicKey, connected, signTransaction } = useWallet();
  const { submit, result, loading, stage, error, estimatedFeeXLM, simulationWarning, reset } = useBet();
  const { showToast } = useToast();

  const [side, setSide] = useState<boolean>(userBet?.isYes ?? true);
  const [amountStr, setAmountStr] = useState("");
  const [slippagePct, setSlippagePct] = useState<number>(5);
  const [showShare, setShowShare] = useState(false);
  const [finalizing, setFinalizing] = useState(false);

  // Lock side if user already has a bet
  useEffect(() => {
    if (userBet) setSide(userBet.isYes);
  }, [userBet]);

  const amount = parseFloat(amountStr) || 0;
  const feeAmount = (amount * TOTAL_FEE_BPS) / 10000;
  const netAmount = amount - feeAmount;

  const nowSec = Math.floor(Date.now() / 1000);
  const isActive =
    !market.resolved &&
    !market.cancelled &&
    market.endTime > nowSec;

  const challengeEnd =
    market.proposalTimestamp !== undefined
      ? market.proposalTimestamp + (market.challengeWindowSecs ?? 86400)
      : undefined;
  const canFinalizeUncontested =
    !market.resolved &&
    !market.cancelled &&
    !market.disputed &&
    challengeEnd !== undefined &&
    nowSec >= challengeEnd;

  // Spendable = total balance minus the locked Stellar reserve + fee headroom.
  // Never let it go negative.
  const spendable = Math.max(0, balance - RESERVE_BUFFER_XLM);

  const isMinValid = amount >= 1;
  const isBalanceValid = amount <= spendable;
  const canSubmit =
    connected && isActive && isMinValid && isBalanceValid && !loading;

  // Calculate potential payout
  const { yesPercent, noPercent } = calculateOdds(
    market.totalYes,
    market.totalNo
  );

  const currentSidePct = side ? yesPercent : noPercent;

  // Mirror PredictionMarket::preview_shares_bps: the bettor's acquired share of
  // the side pool, in basis points, is (amount * 10_000) / (sidePool + amount).
  // The contract expects min_expected_shares (not an odds percentage), so we
  // apply the user's slippage tolerance to this share and clamp to
  // [1, MAX_SLIPPAGE_BPS] to avoid ContractError::InvalidSlippage.
  const currentSidePool = side ? market.totalYes : market.totalNo;
  const expectedSharesBps =
    amount > 0
      ? Math.floor((amount * 10000) / (currentSidePool + amount))
      : 0;
  const minExpectedSharesBps = Math.min(
    MAX_SLIPPAGE_BPS,
    Math.max(
      MIN_SLIPPAGE_BPS,
      Math.floor(expectedSharesBps * (1 - slippagePct / 100))
    )
  );

  const payout = useMemo(() => {
    const winningSide = side ? market.totalYes + netAmount : market.totalNo + netAmount;
    const totalPool = market.totalYes + market.totalNo + netAmount;
    const existingBet = userBet && userBet.isYes === side ? userBet.amount : 0;
    const userTotal = existingBet + netAmount;
    return calculatePayout(userTotal, winningSide, totalPool);
  }, [side, netAmount, market.totalYes, market.totalNo, userBet]);

  const profit = payout - (userBet?.isYes === side ? userBet.amount : 0) - netAmount;
  const profitPercent =
    netAmount > 0 ? ((profit / netAmount) * 100).toFixed(0) : "0";

  const handleSubmit = async () => {
    if (!canSubmit) return;
    reset();
    await submit(market.id, side, amount, minExpectedSharesBps);
  };

  const handleFinalizeOutcome = async () => {
    if (!publicKey || !canFinalizeUncontested || finalizing) return;
    setFinalizing(true);
    try {
      const res = await finalizeMarket(publicKey, market.id, signTransaction);
      if (res.success) {
        showToast("Market outcome finalized!", "success");
        onSuccess?.();
      } else {
        showToast(res.error || "Failed to finalize outcome", "error");
      }
    } finally {
      setFinalizing(false);
    }
  };

  // Show share button after confirmed
  const prevStageRef = React.useRef<TxStage>("idle");
  useEffect(() => {
    if (stage === "confirmed" && prevStageRef.current !== "confirmed") {
      setShowShare(true);
      showToast(`Bet of ${amount} XLM on ${side ? "YES" : "NO"} placed!`, "success");
      onSuccess?.();
    } else if (stage === "failed" && prevStageRef.current !== "failed" && error) {
      showToast(error, "error");
    }
    prevStageRef.current = stage;
  }, [stage, error]);

  const handleSetMax = () => {
    // Max = spendable balance (keeps the locked reserve + fee headroom intact),
    // floored to whole XLM. Never negative.
    setAmountStr(Math.max(0, Math.floor(spendable)).toString());
  };

  const hasExistingBet = userBet !== null;
  const oppositeDisabled = hasExistingBet;

  return (
    <div className="card space-y-5">
      <h3 className="font-heading font-semibold text-lg text-slate-100">
        Place Your Bet
      </h3>

      {/* Existing position */}
      {hasExistingBet && (
        <div className="px-4 py-3 rounded-xl bg-primary-600/10 border border-primary-600/20 text-sm">
          <span className="text-primary-400 font-medium">
            Your position: {userBet.amount.toFixed(2)} XLM on{" "}
            {userBet.isYes ? "YES" : "NO"}
          </span>
        </div>
      )}

      {/* YES / NO toggle */}
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={() => !oppositeDisabled || side === true ? setSide(true) : undefined}
          disabled={oppositeDisabled && !side}
          className={`relative py-3 rounded-xl font-semibold text-sm transition-all duration-200 ${
            side === true
              ? "bg-accent-green/20 text-accent-green border-2 border-accent-green shadow-lg shadow-accent-green/10"
              : oppositeDisabled
                ? "bg-surface-hover text-slate-600 border border-surface-border cursor-not-allowed"
                : "bg-surface-card text-slate-400 border border-surface-border hover:border-accent-green/50 hover:text-accent-green"
          }`}
          title={oppositeDisabled && !side ? `You already bet ${userBet!.isYes ? "YES" : "NO"} on this market` : undefined}
        >
          YES ({yesPercent}%)
        </button>
        <button
          onClick={() => !oppositeDisabled || side === false ? setSide(false) : undefined}
          disabled={oppositeDisabled && side}
          className={`relative py-3 rounded-xl font-semibold text-sm transition-all duration-200 ${
            side === false
              ? "bg-accent-red/20 text-accent-red border-2 border-accent-red shadow-lg shadow-accent-red/10"
              : oppositeDisabled
                ? "bg-surface-hover text-slate-600 border border-surface-border cursor-not-allowed"
                : "bg-surface-card text-slate-400 border border-surface-border hover:border-accent-red/50 hover:text-accent-red"
          }`}
          title={oppositeDisabled && side ? `You already bet ${userBet!.isYes ? "YES" : "NO"} on this market` : undefined}
        >
          NO ({noPercent}%)
        </button>
      </div>

      {/* Amount input */}
      <div className="space-y-2">
        <label className="block text-sm font-medium text-slate-300">
          Amount (XLM)
        </label>
        <div className="relative">
          <input
            type="number"
            min="1"
            step="0.01"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            placeholder="Enter amount"
            className="input-field pr-20"
          />
          <button
            type="button"
            onClick={handleSetMax}
            className="absolute right-2 top-1/2 -translate-y-1/2 px-3 py-1 text-xs font-semibold rounded-lg bg-primary-600/20 text-primary-400 hover:bg-primary-600/30 transition-colors"
          >
            MAX
          </button>
        </div>
        <div className="flex gap-2">
          {QUICK_AMOUNTS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => setAmountStr(q.toString())}
              className="flex-1 py-1.5 text-xs font-medium rounded-lg bg-surface-card border border-surface-border text-slate-400 hover:border-primary-600/50 hover:text-primary-400 transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      </div>

      {/* Slippage tolerance */}
      <div className="space-y-2">
        <label className="block text-sm font-medium text-slate-300">
          Slippage Tolerance
        </label>
        <div className="flex gap-2">
          {SLIPPAGE_OPTIONS.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => setSlippagePct(opt)}
              className={`flex-1 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                slippagePct === opt
                  ? "bg-primary-600/20 border-primary-600/50 text-primary-400"
                  : "bg-surface-card border-surface-border text-slate-400 hover:border-primary-600/50"
              }`}
            >
              {opt}%
            </button>
          ))}
        </div>
      </div>

      {/* Betting slip preview */}
      {amount > 0 && (
        <div className="px-4 py-3 rounded-xl bg-surface-card border border-surface-border space-y-1.5 text-sm">
          <div className="flex justify-between text-slate-400">
            <span>Expected pool share</span>
            <span className="text-slate-200">
              {(expectedSharesBps / 100).toFixed(2)}%
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Min accepted share</span>
            <span className="text-slate-200">
              {(minExpectedSharesBps / 100).toFixed(2)}%
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Potential payout</span>
            <span className="text-accent-green font-medium">
              {payout.toFixed(2)} XLM
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Profit</span>
            <span className={profit >= 0 ? "text-accent-green" : "text-accent-red"}>
              {profit >= 0 ? "+" : ""}
              {profit.toFixed(2)} XLM ({profitPercent}%)
            </span>
          </div>
        </div>
      )}

      {/* Validation errors */}
      {amount > 0 && !isMinValid && (
        <div className="flex items-center gap-2 text-sm text-accent-red">
          <FiAlertCircle className="w-4 h-4" />
          <span>Minimum bet is 1 XLM</span>
        </div>
      )}
      {amount > 0 && isMinValid && !isBalanceValid && (
        <div className="flex items-center gap-2 text-sm text-accent-red">
          <FiAlertCircle className="w-4 h-4" />
          <span>Insufficient balance (max {spendable.toFixed(2)} XLM)</span>
        </div>
      )}

      {/* Submit */}
      <button
        type="button"
        onClick={handleSubmit}
        disabled={!canSubmit}
        className={`w-full py-3 rounded-xl font-semibold text-sm transition-all duration-200 ${
          canSubmit
            ? side
              ? "bg-accent-green text-slate-900 hover:bg-accent-green/90"
              : "bg-accent-red text-white hover:bg-accent-red/90"
            : "bg-surface-hover text-slate-600 cursor-not-allowed"
        }`}
      >
        {loading ? "Placing Bet..." : `Bet on ${side ? "YES" : "NO"}`}
      </button>

      {/* Tx progress */}
      {loading && (
        <TxProgress
          step={stageTxStep(stage)}
          estimatedFeeXLM={estimatedFeeXLM}
          warning={simulationWarning}
        />
      )}

      {/* Share */}
      {showShare && (
        <ShareBetButton
          marketId={market.id}
          side={side}
          amount={amount}
        />
      )}

      {/* Finalize uncontested */}
      {canFinalizeUncontested && (
        <button
          type="button"
          onClick={handleFinalizeOutcome}
          disabled={finalizing}
          className="w-full py-2.5 rounded-xl text-sm font-medium bg-surface-card border border-surface-border text-slate-300 hover:border-primary-600/50 transition-colors"
        >
          {finalizing ? "Finalizing..." : "Finalize Outcome"}
        </button>
      )}
    </div>
  );
}
