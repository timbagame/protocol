import { test, expect } from "bun:test";
import { calculateWinner } from "../src/randomness/index.js";
import { address as solanaAddress } from "@solana/kit";
import { findGamePda } from "../src/contracts/v0.3.0/generated/index.js";
const PROGRAM_ID = solanaAddress("11111111111111111111111111111111");
const getGamePDA = async (randomHash: Uint8Array) =>
  (await findGamePda({ randomHash }, { programAddress: PROGRAM_ID }))[0];
import { validateVerifiedGame } from "../src/web/verification.js";

test("locally verifies the published commitment and winner, rejecting tampered results", async () => {
  const secret = new Uint8Array(32).fill(7);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", secret));
  const hex = (bytes: Uint8Array) =>
    [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const result = await calculateWinner(secret, 3n, 1n);
  const signature = "2".repeat(88);
  const address = "11111111111111111111111111111111";
  const data = {
    gameKey: await getGamePDA(hash),
    signature,
    timestamp: 1,
    participants: [{ address, ticketCount: 1, ticketIndices: [0] }],
    totalTickets: 1,
    winner: address,
    winnerTicketIndex: 0,
    prizeAmount: 1,
    feeAmount: 0,
    tokenMint: address,
    tokenSymbol: "TEST",
    tokenDecimals: 9,
    randomValue: result.randomValue.toString(),
    secretKey: hex(secret),
    randomHash: hex(hash),
    lastSlot: "3",
    transactionSignatures: [signature],
    calculationBreakdown: {
      randomValue: result.randomValue.toString(),
      totalTickets: 1,
      winnerIndex: 0,
      formula: "synthetic",
    },
    explorerUrl: "https://solscan.io",
  };
  await expect(
    validateVerifiedGame(
      { ...data, randomValue: "18446744073709551616" },
      signature,
      PROGRAM_ID,
    ),
  ).rejects.toThrow();
  await expect(
    validateVerifiedGame(
      { ...data, transactionSignatures: undefined },
      signature,
      PROGRAM_ID,
    ),
  ).rejects.toThrow();
  await expect(
    validateVerifiedGame(
      data,
      signature,
      solanaAddress("So11111111111111111111111111111111111111112"),
    ),
  ).rejects.toThrow();
  expect(
    String((await validateVerifiedGame(data, signature, PROGRAM_ID)).winner),
  ).toBe(address);
  await expect(
    validateVerifiedGame(
      { ...data, randomHash: "00".repeat(32) },
      signature,
      PROGRAM_ID,
    ),
  ).rejects.toThrow();
  await expect(
    validateVerifiedGame(
      { ...data, winnerTicketIndex: 1 },
      signature,
      PROGRAM_ID,
    ),
  ).rejects.toThrow();
  await expect(
    validateVerifiedGame(data, "3".repeat(88), PROGRAM_ID),
  ).rejects.toThrow();
});

test("each published input must match on its own", async () => {
  const secret = new Uint8Array(32).fill(9);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", secret));
  const hex = (bytes: Uint8Array) =>
    [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const result = await calculateWinner(secret, 5n, 3n);
  const signature = "2".repeat(88);
  const other = "3".repeat(88);
  const players = [
    "11111111111111111111111111111111",
    "So11111111111111111111111111111111111111112",
    "SysvarRent111111111111111111111111111111111",
  ];
  const participants = players.map((address, index) => ({
    address,
    ticketCount: 1,
    ticketIndices: [index],
  }));
  const winner = players[result.winnerIndex];
  const otherIndex = (result.winnerIndex + 1) % 3;
  const otherWinner = players[otherIndex];
  if (winner === undefined || otherWinner === undefined) {
    throw new Error("The winner index must be in range");
  }
  const data = {
    gameKey: await getGamePDA(hash),
    signature,
    timestamp: 1,
    participants,
    totalTickets: 3,
    winner,
    winnerTicketIndex: result.winnerIndex,
    prizeAmount: 1,
    feeAmount: 0,
    tokenMint: players[1],
    tokenSymbol: "TEST",
    tokenDecimals: 9,
    randomValue: result.randomValue.toString(),
    secretKey: hex(secret),
    randomHash: hex(hash),
    lastSlot: "5",
    // Other transactions of the game may be listed too.
    transactionSignatures: [other, signature],
    calculationBreakdown: {
      randomValue: result.randomValue.toString(),
      totalTickets: 3,
      winnerIndex: result.winnerIndex,
      formula: "synthetic",
    },
    explorerUrl: "https://solscan.io",
  };
  expect(
    String((await validateVerifiedGame(data, signature, PROGRAM_ID)).winner),
  ).toBe(winner);

  const otherValue = (result.randomValue + 1n).toString();
  const breakdown = data.calculationBreakdown;
  const fourth = {
    address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    ticketCount: 1,
    ticketIndices: [3],
  };
  const changed = (index: number, change: object) =>
    participants.map((p, i) => (i === index ? { ...p, ...change } : p));
  const cases: [string, object, string?][] = [
    ["a listed signature that is not the game's", {}, other],
    ["a signature missing from the list", { transactionSignatures: [other] }],
    ["one participant too many", { participants: [...participants, fourth] }],
    [
      "two tickets for one player",
      { participants: changed(1, { ticketCount: 2 }) },
    ],
    [
      "two ticket indices",
      { participants: changed(1, { ticketIndices: [1, 2] }) },
    ],
    [
      "a ticket out of order",
      { participants: changed(1, { ticketIndices: [2] }) },
    ],
    [
      "another random value",
      {
        randomValue: otherValue,
        calculationBreakdown: { ...breakdown, randomValue: otherValue },
      },
    ],
    [
      "another winning ticket",
      {
        winnerTicketIndex: otherIndex,
        calculationBreakdown: { ...breakdown, winnerIndex: otherIndex },
      },
    ],
    ["another winner", { winner: otherWinner }],
    [
      "another random value in the breakdown",
      { calculationBreakdown: { ...breakdown, randomValue: otherValue } },
    ],
    [
      "another winning ticket in the breakdown",
      { calculationBreakdown: { ...breakdown, winnerIndex: otherIndex } },
    ],
    [
      "another ticket count in the breakdown",
      { calculationBreakdown: { ...breakdown, totalTickets: 4 } },
    ],
  ];
  for (const [name, change, called = signature] of cases) {
    await expect(
      validateVerifiedGame({ ...data, ...change }, called, PROGRAM_ID),
      name,
    ).rejects.toThrow("Game verification inputs are inconsistent");
  }
});
