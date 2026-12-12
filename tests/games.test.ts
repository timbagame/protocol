import { describe, expect, test } from "bun:test";
import { address, type Address } from "@solana/kit";
import { decodeFunctionResult, encodeFunctionResult } from "viem";
import { evmGameActions } from "../src/evm/actions.js";
import { timbaAbi } from "../src/evm/v0.1.0/abi.js";
import type { Game } from "../src/contracts/v0.3.0/generated/accounts/game.js";
import {
  gameLifecycle,
  observeEvmGame,
  observeSolanaGame,
  normalizeEvmMembership,
  normalizeSolanaMembership,
  type EvmGame,
  type EvmGameReference,
  type SolanaGameReference,
} from "../src/games/index.js";

const key = address("11111111111111111111111111111111");
const solana: SolanaGameReference = {
  chain: "solana",
  network: "devnet",
  deployment: key,
  gameId: key,
};
const evm: EvmGameReference = {
  chain: "evm",
  chainId: 8453n,
  deployment: "0x123",
  gameId: "0xabc",
};
const solanaAccount: Game = {
  discriminator: new Uint8Array(8),
  creator: key,
  tokenMint: key,
  gameType: 0,
  ticketAmount: 100n,
  totalAmount: 200n,
  minTickets: 2,
  maxTickets: 4,
  ticketsCount: 2,
  createdAt: 1000n,
  timeout: 100n,
  lastSlot: 50n,
  isPrivate: false,
  participants: [key, key],
};
const evmAccount: EvmGame = {
  creator: key,
  token: key,
  gameType: 0,
  status: 1,
  ticketAmount: 100n,
  totalAmount: 200n,
  minPlayers: 2,
  maxPlayers: 4,
  expiresAt: 1100n,
  commitment: "0x01",
  lastEntryBlock: 50n,
  isPrivate: false,
  participants: [key, key],
};

describe("cross-chain games", () => {
  test("accepts uint48 fields as viem decodes them from getGame", () => {
    const player = "0x0000000000000000000000000000000000000001" as const;
    const onChain = decodeFunctionResult({
      abi: timbaAbi,
      functionName: "getGame",
      data: encodeFunctionResult({
        abi: timbaAbi,
        functionName: "getGame",
        result: {
          ...evmAccount,
          creator: player,
          token: player,
          commitment: `0x${"01".repeat(32)}`,
          expiresAt: 1100,
          lastEntryBlock: 50,
          participants: [player, player],
        },
      }),
    });
    expect(typeof onChain.expiresAt).toBe("number");
    const observed = observeEvmGame(evm, onChain).game!;
    expect(observed.expiresAt).toBe(1100n);
    expect(observed.entropyPosition.value).toBe(50n);
    expect(evmGameActions(onChain, player, 1099n, 10n).join).toBe(false);
    expect(evmGameActions(onChain, player, 1110n, 10n).refund).toBe(true);
  });

  test("normalizes amounts and terms without conflating slots and blocks", () => {
    const a = observeSolanaGame(solana, solanaAccount).game!;
    const b = observeEvmGame(evm, evmAccount).game!;
    expect(a.expiresAt).toBe(b.expiresAt);
    expect(a.ticketAmount).toBe(b.ticketAmount);
    expect(a.participantCount).toBe(b.participantCount);
    expect(a.minimumParticipants).toBe(b.minimumParticipants);
    expect(a.commitment).toBeNull();
    expect(a.entropyPosition.kind).toBe("solana-slot");
    expect(b.entropyPosition.kind).toBe("evm-block");
    expect(b.reference).toEqual(evm);
    expect(
      observeEvmGame(evm, { ...evmAccount, ticketAmount: 1n << 100n }).game!
        .ticketAmount,
    ).toBe(1n << 100n);
  });
  test("absence needs a terminal event; empty zero-pot accounts remain open", () => {
    expect(observeSolanaGame(solana, null).status).toBe("unknown");
    expect(
      observeSolanaGame(solana, null, { gameKey: key, outcome: "closed" })
        .status,
    ).toBe("closed");
    expect(
      observeSolanaGame(solana, null, { gameKey: key, outcome: "completed" })
        .status,
    ).toBe("completed");
    expect(() =>
      observeSolanaGame(solana, null, {
        gameKey: "wrong",
        outcome: "completed",
      }),
    ).toThrow();
    expect(
      observeSolanaGame(solana, {
        ...solanaAccount,
        totalAmount: 0n,
        participants: [],
        ticketsCount: 0,
      }).status,
    ).toBe("open");
    expect(observeEvmGame(evm, { ...evmAccount, status: 0 }).status).toBe(
      "unknown",
    );
    expect(observeEvmGame(evm, { ...evmAccount, status: 2 }).status).toBe(
      "completed",
    );
    expect(observeEvmGame(evm, { ...evmAccount, status: 3 }).status).toBe(
      "closed",
    );
  });
  test("rejects unknown layouts and inconsistent participant counts", () => {
    expect(() => observeEvmGame(evm, { ...evmAccount, status: 4 })).toThrow();
    expect(() => observeEvmGame(evm, { ...evmAccount, gameType: 2 })).toThrow();
    expect(() =>
      observeSolanaGame(solana, { ...solanaAccount, ticketsCount: 3 }),
    ).toThrow();
  });
  test("matches expiry, full-game and live-buffer boundaries on both adapters", () => {
    for (const observation of [
      observeEvmGame(evm, evmAccount),
      observeSolanaGame(solana, solanaAccount),
    ]) {
      const game = observation.game!;
      expect(gameLifecycle(game, 1099n, 10n)).toMatchObject({
        canJoin: true,
        canSettle: false,
        canRefund: false,
      });
      expect(gameLifecycle(game, 1100n, 10n)).toMatchObject({
        canJoin: false,
        canSettle: true,
        canRefund: false,
      });
      expect(gameLifecycle(game, 1110n, 10n)).toMatchObject({
        canSettle: false,
        canRefund: true,
      });
      expect(gameLifecycle(game, 1110n, 20n).canSettle).toBe(true);
      expect(
        gameLifecycle({ ...game, participantCount: 1 }, 1100n, 10n).canRefund,
      ).toBe(true);
      expect(
        gameLifecycle({ ...game, participantCount: 4 }, 1000n, 10n).canSettle,
      ).toBe(true);
      expect(
        gameLifecycle({ ...game, status: "closed" }, 1110n, 10n),
      ).toMatchObject({ canJoin: false, canSettle: false, canRefund: false });
    }
  });
  test("normalizes swap-removal and last-removal events", () => {
    const a = normalizeSolanaMembership(solana, {
      name: "PlayerRefunded",
      data: {
        gameKey: key,
        player: key,
        ticketIndex: 0,
        ticketsCount: 1,
        totalAmount: 100n,
        movedParticipant: key,
        lastSlot: 51n,
        timestamp: 1110n,
      },
    });
    const b = normalizeEvmMembership(evm, {
      name: "PlayerRefunded",
      gameId: "0xABC",
      player: key,
      removedIndex: 0n,
      movedParticipant: key,
    });
    expect(a.kind).toBe(b.kind);
    expect(a.index).toBe(b.index);
    expect(a.movedParticipant).toBe(b.movedParticipant);
    expect(
      normalizeEvmMembership(evm, {
        name: "PlayerRefunded",
        gameId: "0xabc",
        player: key,
        removedIndex: 0n,
        movedParticipant: "0x" + "0".repeat(40),
      }).movedParticipant,
    ).toBeNull();
    expect(() =>
      normalizeEvmMembership(evm, {
        name: "PlayerJoined",
        gameId: "other",
        player: key,
        index: 0n,
      }),
    ).toThrow();
    expect(() =>
      normalizeEvmMembership(evm, {
        name: "PlayerJoined",
        gameId: "0xabc",
        player: key,
        index: 1n << 64n,
      }),
    ).toThrow();
  });
});
test("rejects Solana membership events for other games or invalid ticket indexes", () => {
  const joined = (gameKey: Address, ticketIndex: number) => ({
    name: "PlayerJoined" as const,
    data: {
      gameKey,
      player: key,
      ticketIndex,
      ticketsCount: 1,
      totalAmount: 100n,
      lastSlot: 51n,
      timestamp: 1110n,
    },
  });
  const otherGame = address("SysvarC1ock11111111111111111111111111111111");
  expect(() => normalizeSolanaMembership(solana, joined(otherGame, 0))).toThrow(
    "Event belongs to another game",
  );
  for (const index of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => normalizeSolanaMembership(solana, joined(key, index))).toThrow(
      "Invalid participant index",
    );
  }
  expect(normalizeSolanaMembership(solana, joined(key, 3)).index).toBe(3);
});

for (const [kind, expected] of [
  [0, "coinflip"],
  [1, "giveaway"],
] as const) {
  test(`both chain adapters preserve ${expected} and participants`, () => {
    const a = observeSolanaGame(solana, {
      ...solanaAccount,
      gameType: kind,
    }).game;
    const b = observeEvmGame(evm, { ...evmAccount, gameType: kind }).game;
    for (const game of [a, b]) {
      if (!game) throw new Error("Expected an active observed game");
      expect(game.gameType).toBe(expected);
      expect(game.participants).toEqual([key, key]);
    }
    if (!a || !b) throw new Error("Expected both chain games");
    expect(a.participants).not.toBe(solanaAccount.participants);
    expect(b.participants).not.toBe(evmAccount.participants);
  });
}

test("lifecycle rejects invalid buffers and does not permit joining a full game", () => {
  const game = observeEvmGame(evm, {
    ...evmAccount,
    participants: [key, key, key, key],
  }).game;
  if (!game) throw new Error("Expected an active observed game");
  expect(gameLifecycle(game, 1099n, 10n).canJoin).toBe(false);
  for (const [now, buffer] of [
    [-1n, 10n],
    [1n, 0n],
    [1n, -1n],
  ] as const) {
    expect(() => gameLifecycle(game, now, buffer)).toThrow(
      "Invalid time or buffer",
    );
  }
});

/** The exact message of the error `run` throws. */
function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error("Expected an error");
}

test("each rejection says what is wrong", () => {
  expect(
    messageOf(() =>
      observeSolanaGame(solana, null, { gameKey: "wrong", outcome: "closed" }),
    ),
  ).toBe("Terminal event belongs to another game");
  expect(
    messageOf(() =>
      observeSolanaGame(solana, { ...solanaAccount, ticketsCount: 3 }),
    ),
  ).toBe("Participant count mismatch");
  expect(
    messageOf(() =>
      observeSolanaGame(solana, {
        ...solanaAccount,
        gameType: 2 as Game["gameType"],
      }),
    ),
  ).toBe("Unknown game type");
  expect(
    messageOf(() => observeEvmGame(evm, { ...evmAccount, gameType: 2 })),
  ).toBe("Unknown game type");
  expect(
    messageOf(() => observeEvmGame(evm, { ...evmAccount, status: 4 })),
  ).toBe("Unknown game status");
  expect(
    messageOf(() =>
      normalizeEvmMembership(evm, {
        name: "PlayerJoined",
        gameId: "0xabd",
        player: key,
        index: 0n,
      }),
    ),
  ).toBe("Event belongs to another game");
  expect(
    messageOf(() =>
      gameLifecycle(observeEvmGame(evm, evmAccount).game!, -1n, 1n),
    ),
  ).toBe("Invalid time or buffer");
});

test("lifecycle accepts time zero and the smallest buffer", () => {
  const game = observeEvmGame(evm, evmAccount).game!;
  expect(gameLifecycle(game, 0n, 1n)).toEqual({
    expired: false,
    recoveryAt: 1101n,
    canJoin: true,
    canSettle: false,
    canRefund: false,
  });
});

test("participant indexes are the safe integers from 0 up", () => {
  const joined = (index: bigint) =>
    normalizeEvmMembership(evm, {
      name: "PlayerJoined",
      gameId: "0xabc",
      player: key,
      index,
    });
  const refunded = (removedIndex: bigint) =>
    normalizeEvmMembership(evm, {
      name: "PlayerRefunded",
      gameId: "0xabc",
      player: key,
      removedIndex,
      movedParticipant: key,
    });
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  for (const membership of [joined, refunded]) {
    expect(membership(0n).index).toBe(0);
    expect(membership(1n).index).toBe(1);
    expect(membership(max - 1n).index).toBe(Number.MAX_SAFE_INTEGER - 1);
    expect(membership(max).index).toBe(Number.MAX_SAFE_INTEGER);
    for (const index of [
      -1n,
      max + 1n,
      max + 2n,
      -max,
      1n << 64n,
      -(1n << 64n),
    ])
      expect(messageOf(() => membership(index))).toBe(
        "Invalid participant index",
      );
  }
  const solanaJoined = (ticketIndex: number) =>
    normalizeSolanaMembership(solana, {
      name: "PlayerJoined",
      data: {
        gameKey: key,
        player: key,
        ticketIndex,
        ticketsCount: 1,
        totalAmount: 100n,
        lastSlot: 51n,
        timestamp: 1110n,
      },
    });
  expect(solanaJoined(0).index).toBe(0);
  expect(solanaJoined(Number.MAX_SAFE_INTEGER).index).toBe(
    Number.MAX_SAFE_INTEGER,
  );
  for (const index of [
    -1,
    0.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ])
    expect(messageOf(() => solanaJoined(index))).toBe(
      "Invalid participant index",
    );
});

test("only a refund names a moved participant, and only the zero address means none", () => {
  const joinedData = {
    gameKey: key,
    player: key,
    ticketIndex: 2,
    ticketsCount: 3,
    totalAmount: 100n,
    lastSlot: 51n,
    timestamp: 1110n,
  };
  expect(
    normalizeSolanaMembership(solana, {
      name: "PlayerJoined",
      data: joinedData,
    }),
  ).toStrictEqual({
    reference: solana,
    kind: "joined",
    player: key,
    index: 2,
    movedParticipant: null,
  });
  // A joined event never moves anyone, whatever else its data carries.
  expect(
    normalizeSolanaMembership(solana, {
      name: "PlayerJoined",
      data: { ...joinedData, movedParticipant: key } as typeof joinedData,
    }).movedParticipant,
  ).toBeNull();
  expect(
    normalizeSolanaMembership(solana, {
      name: "PlayerRefunded",
      data: { ...joinedData, movedParticipant: null },
    }),
  ).toStrictEqual({
    reference: solana,
    kind: "refunded",
    player: key,
    index: 2,
    movedParticipant: null,
  });
  expect(
    normalizeEvmMembership(evm, {
      name: "PlayerJoined",
      gameId: "0xABC",
      player: key,
      index: 2n,
    }),
  ).toStrictEqual({
    reference: evm,
    kind: "joined",
    player: key,
    index: 2,
    movedParticipant: null,
  });
  const moved = (movedParticipant: string) =>
    normalizeEvmMembership(evm, {
      name: "PlayerRefunded",
      gameId: "0xabc",
      player: key,
      removedIndex: 1n,
      movedParticipant,
    }).movedParticipant;
  const zero = `0x${"0".repeat(40)}`;
  expect(moved(zero)).toBeNull();
  expect(moved(zero.toUpperCase())).toBeNull();
  for (const address of [
    `0x${"0".repeat(39)}1`,
    `0x1${"0".repeat(39)}`,
    // The zero address is the whole text, not a part of it.
    `${zero}1`,
    `${zero}0`,
    `1${zero}`,
    `0x${zero}`,
    `0x${"0".repeat(39)}`,
    `${zero}\n`,
    "",
  ])
    expect(moved(address)).toBe(address);
});
