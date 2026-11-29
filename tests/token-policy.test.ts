import { expect, test } from "bun:test";
import { SolanaAddressSchema } from "../src/common/index.js";
import { evaluateTokenPolicy, TokenPolicySchema } from "../src/oracle/index.js";
const policy = TokenPolicySchema.parse({
  mint: "So11111111111111111111111111111111111111112",
  enabled: true,
  minimumAmountRaw: "100",
  acceptedMinimumAmountRaw: "95",
  revision: 1,
  effectiveAt: "2026-09-01T00:00:00Z",
});
test("policy evaluation preserves the accepted minimum boundary and rejection precedence", () => {
  expect(evaluateTokenPolicy([], policy.mint, 100n)).toEqual({
    accepted: false,
    code: "unsupported_mint",
  });
  expect(
    evaluateTokenPolicy([{ ...policy, enabled: false }], policy.mint, 0n),
  ).toMatchObject({ accepted: false, code: "token_disabled" });
  expect(evaluateTokenPolicy([policy], policy.mint, 94n)).toMatchObject({
    accepted: false,
    code: "amount_below_minimum",
  });
  expect(evaluateTokenPolicy([policy], policy.mint, 95n)).toEqual({
    accepted: true,
    policy,
  });
  expect(evaluateTokenPolicy([policy], policy.mint)).toEqual({
    accepted: true,
    policy,
  });
  const other = {
    ...policy,
    mint: SolanaAddressSchema.parse("11111111111111111111111111111111"),
  };
  expect(evaluateTokenPolicy([other, policy], policy.mint, 95n)).toEqual({
    accepted: true,
    policy,
  });
});

test("policy parsing reports invalid amounts instead of throwing", () => {
  for (const amounts of [
    { minimumAmountRaw: "x" },
    { acceptedMinimumAmountRaw: 5 },
    { minimumAmountRaw: null, acceptedMinimumAmountRaw: "1e3" },
  ]) {
    const result = TokenPolicySchema.safeParse({ ...policy, ...amounts });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path[0]).toBe(Object.keys(amounts)[0]);
  }
  // A bad amount gets only its own issue. A partly numeric one must not reach
  // the comparison, where BigInt would throw or compare a value that is not a u64.
  for (const amounts of [
    { minimumAmountRaw: "-5" },
    { minimumAmountRaw: "5x" },
    { acceptedMinimumAmountRaw: " 200" },
    { acceptedMinimumAmountRaw: "5x" },
  ]) {
    const result = TokenPolicySchema.safeParse({ ...policy, ...amounts });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([
      Object.keys(amounts),
    ]);
  }
  const above = TokenPolicySchema.safeParse({
    ...policy,
    acceptedMinimumAmountRaw: "101",
  });
  expect(above.error?.issues[0]?.path).toEqual(["acceptedMinimumAmountRaw"]);
});
