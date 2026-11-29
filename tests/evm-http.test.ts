import { describe, expect, test } from "bun:test";
import {
  addressSchema,
  evmAuthorizationSchema,
  evmGamePageSchema,
  evmGameResponseSchema,
  evmMetadataSchema,
  evmPrivateJoinSchema,
  evmTokenSchema,
  uintSchema,
} from "../src/evm/http.js";

const lower = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed" as const;
const checksummed = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed" as const;
const other = "0x0000000000000000000000000000000000000001" as const;
const hash = `0x${"ab".repeat(32)}` as const;
const token = (overrides: Record<string, unknown> = {}) => ({
  address: lower,
  symbol: "USDC",
  decimals: 6,
  minimumAmount: "1",
  ...overrides,
});
const metadata = (overrides: Record<string, unknown> = {}) => ({
  chainId: 1,
  address: lower,
  version: "0.1.0",
  tokens: [token()],
  ...overrides,
});
const accepts =
  (schema: { safeParse: (v: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    schema.safeParse(value).success;

describe("EVM HTTP schemas", () => {
  test("addresses are whole 20-byte hex strings and come back checksummed", () => {
    expect(addressSchema.parse(lower)).toBe(checksummed);
    for (const bad of [`x${lower}`, `${lower}0`, lower.slice(0, 41)])
      expect(addressSchema.safeParse(bad).success).toBe(false);
  });
  test("uints are canonical decimal text below 2^256", () => {
    const ok = accepts(uintSchema);
    for (const good of ["0", "1", "10", "100", (2n ** 256n - 1n).toString()])
      expect(ok(good)).toBe(true);
    for (const bad of ["01", "1a", "a1", "-1", "", (2n ** 256n).toString()])
      expect(ok(bad)).toBe(false);
  });
  test("tokens check the symbol, decimals and a positive minimum", () => {
    const ok = (overrides: Record<string, unknown>) =>
      evmTokenSchema.safeParse(token(overrides)).success;
    for (const symbol of ["A", "a_B-9", "S".repeat(16)])
      expect(ok({ symbol })).toBe(true);
    for (const symbol of ["", "S".repeat(17), "US.C", "US C"])
      expect(ok({ symbol })).toBe(false);
    for (const decimals of [0, 36]) expect(ok({ decimals })).toBe(true);
    for (const decimals of [-1, 37, 1.5]) expect(ok({ decimals })).toBe(false);
    expect(ok({ minimumAmount: "0" })).toBe(false);
    expect(ok({ minimumAmount: "2" })).toBe(true);
    expect(ok({ extra: true })).toBe(false);
  });
  test("metadata checks its version, limits and token list", () => {
    const ok = (overrides: Record<string, unknown>) =>
      evmMetadataSchema.safeParse(metadata(overrides)).success;
    expect(evmMetadataSchema.parse(metadata())).toEqual({
      chainId: 1,
      address: checksummed,
      version: "0.1.0",
      confirmations: 2,
      tokens: [{ ...token(), address: checksummed }],
    });
    expect(ok({ version: "0.2.0" })).toBe(false);
    for (const confirmations of [1, 256])
      expect(ok({ confirmations })).toBe(true);
    for (const confirmations of [0, 257])
      expect(ok({ confirmations })).toBe(false);
    for (const buffer of [1, 86400]) expect(ok({ buffer })).toBe(true);
    for (const buffer of [0, 86401]) expect(ok({ buffer })).toBe(false);
    expect(ok({ tokens: [] })).toBe(false);
    expect(
      ok({ tokens: [token(), token({ address: other, symbol: "DAI" })] }),
    ).toBe(true);
    const duplicates = [
      // The same address in another case is the same token.
      [token(), token({ address: checksummed, symbol: "DAI" })],
      [token(), token({ address: other, symbol: "usdc" })],
    ];
    for (const tokens of duplicates) {
      const result = evmMetadataSchema.safeParse(metadata({ tokens }));
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe("Duplicate token policy");
    }
  });
  test("private joins need a 32-byte game id and a whole-byte proof", () => {
    const join = {
      gameId: hash,
      player: lower,
      deadline: "5",
      proof: "0xabcd" as const,
    };
    expect(evmPrivateJoinSchema.parse(join)).toEqual({
      ...join,
      player: checksummed,
    });
    const ok = (overrides: Record<string, unknown>) =>
      evmPrivateJoinSchema.safeParse({ ...join, ...overrides }).success;
    for (const gameId of [
      hash.slice(0, 65),
      `${hash}a`,
      `x${hash}`,
      `0x${"g".repeat(64)}`,
    ])
      expect(ok({ gameId })).toBe(false);
    for (const proof of ["0x", "0xabc", "x0xab", "0xab ", "0xzz"])
      expect(ok({ proof })).toBe(false);
    expect(ok({ proof: `0x${"a".repeat(8192)}` })).toBe(true);
    expect(ok({ proof: `0x${"a".repeat(8194)}` })).toBe(false);
  });
  test("authorizations keep the request and its commitment", () => {
    const request = {
      creator: lower,
      token: other,
      gameType: 1 as const,
      amount: "10",
      minPlayers: 2,
      maxPlayers: 3,
      timeout: 300,
      isPrivate: false,
      nonce: "0",
      deadline: "9",
      commitment: hash,
    };
    expect(
      evmAuthorizationSchema.parse({
        gameId: hash,
        request,
        signature: "0x01" as const,
      }),
    ).toEqual({
      gameId: hash,
      request: { ...request, creator: checksummed },
      signature: "0x01" as const,
    });
  });
  const baseGame = {
    creator: lower,
    token: other,
    gameType: 0 as const,
    status: 3,
    isPrivate: true,
    minPlayers: 2,
    maxPlayers: 4,
    expiresAt: "100",
    ticketAmount: "1",
    totalAmount: "0",
    commitment: hash,
    lastEntryBlock: "7",
    participants: [lower],
  };
  const game = (overrides: Record<string, unknown> = {}) => ({
    ...baseGame,
    ...overrides,
  });
  const decodedGame = {
    ...baseGame,
    creator: checksummed,
    expiresAt: 100n,
    ticketAmount: 1n,
    totalAmount: 0n,
    lastEntryBlock: 7n,
    participants: [checksummed],
  };
  const events = [
    {
      transactionHash: hash,
      event: {
        kind: "completed",
        winner: lower,
        prize: "10",
        fee: "1",
        secret: null,
      },
    },
  ];
  const decodedEvents = [
    {
      transactionHash: hash,
      event: {
        kind: "completed",
        winner: checksummed,
        prize: 10n,
        fee: 1n,
        secret: null,
      },
    },
  ];
  test("game responses decode every field", () => {
    expect(evmGameResponseSchema.parse({ game: game(), events })).toEqual({
      game: decodedGame,
      events: decodedEvents,
    });
    const ok = (overrides: Record<string, unknown>) =>
      evmGameResponseSchema.safeParse({ game: game(overrides), events: [] })
        .success;
    expect(ok({ status: 0 })).toBe(true);
    for (const status of [-1, 4]) expect(ok({ status })).toBe(false);
    for (const expiresAt of ["01", "1a", "a1", "-1"])
      expect(ok({ expiresAt })).toBe(false);
    for (const commitment of [`x${hash}`, `${hash}a`])
      expect(ok({ commitment })).toBe(false);
  });
  test("game pages add each game's id", () => {
    expect(
      evmGamePageSchema.parse({
        games: [{ id: hash, game: game(), events }],
        nextOffset: null,
      }),
    ).toEqual({
      games: [{ id: hash, game: decodedGame, events: decodedEvents }],
      nextOffset: null,
    });
  });
});
