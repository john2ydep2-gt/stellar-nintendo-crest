/**
 * Soroban contract error code mapping and extraction utilities.
 */

export interface ContractErrorInfo {
  code: number;
  name: string;
  message: string;
  resolution: string;
}

export const CONTRACT_ERRORS: Record<number, ContractErrorInfo> = {
  // Slippage errors
  1: {
    code: 1,
    name: "SlippageExceeded",
    message: "The trade would exceed your maximum slippage tolerance.",
    resolution: "Increase your slippage tolerance or reduce the trade size and try again.",
  },
  2: {
    code: 2,
    name: "InvalidSlippage",
    message: "The slippage tolerance provided is invalid.",
    resolution: "Provide a slippage tolerance between 0 and 100% (e.g., 0.5 for 0.5%).",
  },
  // Market errors (21-28)
  21: {
    code: 21,
    name: "MarketExpired",
    message: "Market has already expired.",
    resolution: "This market is no longer accepting trades. Browse active markets instead.",
  },
  22: {
    code: 22,
    name: "OutcomeAlreadySubmitted",
    message: "Outcome has already been submitted.",
    resolution: "The outcome for this market has already been recorded. No further action is needed.",
  },
  23: {
    code: 23,
    name: "MarketNotActive",
    message: "Market is not currently active.",
    resolution: "Wait for the market to become active or choose a different market.",
  },
  24: {
    code: 24,
    name: "MarketNotFound",
    message: "Market could not be found.",
    resolution: "Verify the market ID and refresh the page.",
  },
  25: {
    code: 25,
    name: "InsufficientBalance",
    message: "Insufficient balance for this operation.",
    resolution: "Add funds to your wallet or reduce the amount and try again.",
  },
  26: {
    code: 26,
    name: "InvalidAmount",
    message: "The amount provided is invalid.",
    resolution: "Enter a positive amount within the allowed limits.",
  },
  27: {
    code: 27,
    name: "Unauthorized",
    message: "You are not authorized to perform this action.",
    resolution: "Connect the correct wallet or contact the market creator.",
  },
  28: {
    code: 28,
    name: "MarketClosed",
    message: "Market is closed for trading.",
    resolution: "This market is no longer accepting new positions.",
  },
  // Unified contract error codes (100-399)
  100: {
    code: 100,
    name: "InvalidInput",
    message: "One or more inputs are invalid.",
    resolution: "Review your inputs and ensure all fields are correctly filled.",
  },
  101: {
    code: 101,
    name: "InvalidAddress",
    message: "The provided address is invalid.",
    resolution: "Verify the wallet address format and try again.",
  },
  102: {
    code: 102,
    name: "InvalidSignature",
    message: "The transaction signature is invalid.",
    resolution: "Re-sign the transaction with your wallet and try again.",
  },
  103: {
    code: 103,
    name: "InsufficientFunds",
    message: "Insufficient funds to complete the transaction.",
    resolution: "Ensure your wallet has enough balance to cover the amount plus fees.",
  },
  104: {
    code: 104,
    name: "OperationNotAllowed",
    message: "This operation is not allowed.",
    resolution: "Check the market state and your permissions before retrying.",
  },
  105: {
    code: 105,
    name: "AlreadyInitialized",
    message: "The contract has already been initialized.",
    resolution: "No action needed; the contract is ready for use.",
  },
  106: {
    code: 106,
    name: "NotInitialized",
    message: "The contract has not been initialized.",
    resolution: "Contact the administrator to initialize the contract.",
  },
  107: {
    code: 107,
    name: "Paused",
    message: "The contract is currently paused.",
    resolution: "Wait for the contract to be unpaused and try again.",
  },
  108: {
    code: 108,
    name: "DeadlineExceeded",
    message: "The transaction deadline has been exceeded.",
    resolution: "Retry the transaction with a longer deadline.",
  },
  109: {
    code: 109,
    name: "DuplicateOperation",
    message: "This operation has already been performed.",
    resolution: "Refresh the page to see the latest state.",
  },
  110: {
    code: 110,
    name: "InvalidState",
    message: "The contract is in an invalid state for this operation.",
    resolution: "Refresh the page and try again; if the issue persists, contact support.",
  },
  200: {
    code: 200,
    name: "MarketError",
    message: "A market-related error occurred.",
    resolution: "Refresh the page and verify the market details before retrying.",
  },
  201: {
    code: 201,
    name: "MarketAlreadyExists",
    message: "A market with this identifier already exists.",
    resolution: "Use a different market identifier or edit the existing market.",
  },
  202: {
    code: 202,
    name: "MarketNotResolved",
    message: "The market has not been resolved yet.",
    resolution: "Wait for the market to be resolved before performing this action.",
  },
  203: {
    code: 203,
    name: "MarketAlreadyResolved",
    message: "The market has already been resolved.",
    resolution: "No further resolution actions are needed for this market.",
  },
  204: {
    code: 204,
    name: "InvalidOutcome",
    message: "The provided outcome is invalid.",
    resolution: "Select a valid outcome option and try again.",
  },
  205: {
    code: 205,
    name: "MarketNotOpen",
    message: "The market is not open for this operation.",
    resolution: "Check the market status and try again when it is open.",
  },
  300: {
    code: 300,
    name: "PositionError",
    message: "A position-related error occurred.",
    resolution: "Review your position details and try again.",
  },
  301: {
    code: 301,
    name: "PositionNotFound",
    message: "The specified position could not be found.",
    resolution: "Refresh the page to load your latest positions.",
  },
  302: {
    code: 302,
    name: "PositionAlreadyClosed",
    message: "This position has already been closed.",
    resolution: "No further action is needed for this position.",
  },
  303: {
    code: 303,
    name: "InsufficientPositionSize",
    message: "The position size is insufficient for this operation.",
    resolution: "Increase the position size or choose a different operation.",
  },
  304: {
    code: 304,
    name: "PositionLimitExceeded",
    message: "The position limit has been exceeded.",
    resolution: "Reduce the position size to stay within the allowed limit.",
  },
  305: {
    code: 305,
    name: "InvalidPosition",
    message: "The position data is invalid.",
    resolution: "Refresh the page and verify the position details before retrying.",
  },
  400: {
    code: 400,
    name: "OracleError",
    message: "An oracle-related error occurred.",
    resolution: "Wait for the oracle to update and try again.",
  },
  401: {
    code: 401,
    name: "OracleNotAvailable",
    message: "The oracle is currently unavailable.",
    resolution: "Try again later or contact support if the issue persists.",
  },
  402: {
    code: 402,
    name: "InvalidOracleData",
    message: "The oracle returned invalid data.",
    resolution: "Wait for the next oracle update and try again.",
  },
};

/**
 * Extract a Soroban contract error code from an error message.
 *
 * Only matches Soroban-specific patterns to avoid false positives from
 * arbitrary numbers embedded in generic HTTP/network error messages.
 */
export function extractContractErrorCode(error: unknown): number | null {
  const text =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : String(error ?? "");

  // Soroban pattern: Error(Contract, #N)
  const contractMatch = text.match(/Error\(Contract,\s*#(\d+)\)/);
  if (contractMatch) {
    return Number(contractMatch[1]);
  }

  // HostError pattern: HostError ... #N
  const hostMatch = text.match(/HostError.*?#(\d+)/);
  if (hostMatch) {
    return Number(hostMatch[1]);
  }

  // Explicit #N pattern (e.g., "contract error #21")
  const hashMatch = text.match(/#(\d+)/);
  if (hashMatch) {
    return Number(hashMatch[1]);
  }

  return null;
}

/**
 * Resolve a user-facing error message and resolution advice for a given error.
 */
export function getContractErrorMessage(error: unknown): {
  message: string;
  resolution: string;
  code: number | null;
} {
  const code = extractContractErrorCode(error);
  if (code !== null && CONTRACT_ERRORS[code]) {
    const info = CONTRACT_ERRORS[code];
    return { message: info.message, resolution: info.resolution, code };
  }

  const fallback =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "An unexpected error occurred.";

  return {
    message: fallback || "An unexpected error occurred.",
    resolution: "Please try again. If the problem persists, contact support.",
    code,
  };
}
