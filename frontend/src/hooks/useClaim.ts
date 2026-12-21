import { useState, useCallback } from 'react';
import { useWallet } from '@/hooks/useWallet';
import { claimRewards } from '@/services/market';
import type { TxStage } from '@/types';

export function useClaim() {
  const { address, signTransaction } = useWallet();
  const [stage, setStage] = useState<TxStage>('idle');
  const [error, setError] = useState<string | null>(null);

  const claim = useCallback(
    async (marketIds: string[]) => {
      if (!address) {
        setError('Wallet not connected');
        return;
      }
      try {
        setError(null);
        setStage('signing');
        const tx = await claimRewards(address, marketIds);
        await signTransaction(tx);
        setStage('pending');
        setStage('confirmed');
      } catch (e) {
        setStage('failed');
        setError(e instanceof Error ? e.message : 'Claim failed');
      }
    },
    [address, signTransaction],
  );

  return { claim, stage, error };
}
