import {
  CONTRACT_ERRORS,
  extractContractErrorCode,
  getContractErrorMessage,
} from "./contract-errors";

describe("extractContractErrorCode", () => {
  it("extracts code from Soroban Error(Contract, #N) pattern", () => {
    expect(extractContractErrorCode("Error(Contract, #21)")).toBe(21);
    expect(extractContractErrorCode(new Error("Error(Contract, #24)"))).toBe(24);
  });

  it("extracts code from HostError pattern", () => {
    expect(
      extractContractErrorCode("HostError: Error(Contract, #22) at ...")
    ).toBe(22);
    expect(extractContractErrorCode("HostError #25 occurred")).toBe(25);
  });

  it("extracts code from explicit #N pattern", () => {
    expect(extractContractErrorCode("contract error #23")).toBe(23);
    expect(extractContractErrorCode("failed with #1")).toBe(1);
  });

  it("returns null for generic HTTP/network errors with embedded numbers", () => {
    expect(extractContractErrorCode("HTTP 502 on market 23")).toBeNull();
    expect(extractContractErrorCode("Market 21 network timeout")).toBeNull();
    expect(extractContractErrorCode("HTTP 24 error")).toBeNull();
    expect(extractContractErrorCode("Request failed with status 28")).toBeNull();
    expect(extractContractErrorCode(new Error("Network error 22"))).toBeNull();
  });

  it("returns null for messages without any code", () => {
    expect(extractContractErrorCode("Something went wrong")).toBeNull();
    expect(extractContractErrorCode("")).toBeNull();
  });
});

describe("CONTRACT_ERRORS coverage", () => {
  it("includes slippage error codes", () => {
    expect(CONTRACT_ERRORS[1]?.name).toBe("SlippageExceeded");
    expect(CONTRACT_ERRORS[2]?.name).toBe("InvalidSlippage");
  });

  it("includes unified 100-399 error codes", () => {
    expect(CONTRACT_ERRORS[100]).toBeDefined();
    expect(CONTRACT_ERRORS[200]).toBeDefined();
    expect(CONTRACT_ERRORS[300]).toBeDefined();
    expect(CONTRACT_ERRORS[400]).toBeDefined();
  });

  it("provides message and resolution for every mapped code", () => {
    for (const info of Object.values(CONTRACT_ERRORS)) {
      expect(info.message.length).toBeGreaterThan(0);
      expect(info.resolution.length).toBeGreaterThan(0);
    }
  });
});

describe("getContractErrorMessage", () => {
  it("maps known Soroban errors to user-facing copy", () => {
    const result = getContractErrorMessage("Error(Contract, #21)");
    expect(result.code).toBe(21);
    expect(result.message).toBe(CONTRACT_ERRORS[21].message);
    expect(result.resolution).toBe(CONTRACT_ERRORS[21].resolution);
  });

  it("falls back for non-Soroban errors without false mapping", () => {
    const result = getContractErrorMessage("HTTP 502 on market 23");
    expect(result.code).toBeNull();
    expect(result.message).toBe("HTTP 502 on market 23");
  });
});
