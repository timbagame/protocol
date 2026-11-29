import { expect, test } from "bun:test";
import {
  calculateWinner,
  createWinnerSeed,
  selectWinnerFromEntropy,
} from "../src/randomness/index.js";
test("encodes the contract's 32-byte secret and little-endian slot", () => {
  const seed = createWinnerSeed(
    new Uint8Array(32).fill(7),
    0x0102030405060708n,
  );
  expect(Array.from(seed.slice(32))).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
});
test("slides overlapping windows when the first u64 is rejected", () => {
  const entropy = new Uint8Array(32).fill(255);
  entropy[8] = 0;
  expect(selectWinnerFromEntropy(entropy, 2n)).toEqual({
    randomValue: 0x00ff_ffff_ffff_ffffn,
    winnerIndex: 1,
  });
  expect(() =>
    selectWinnerFromEntropy(new Uint8Array(32).fill(255), 2n),
  ).toThrow();
});
test("validates bounds", async () => {
  expect(() => selectWinnerFromEntropy(new Uint8Array(32), 0n)).toThrow();
  expect(() => createWinnerSeed(new Uint8Array(31), 0n)).toThrow();
  expect(() => createWinnerSeed(new Uint8Array(32), -1n)).toThrow();
  expect(
    (await calculateWinner(new Uint8Array(32).fill(1), 123456n, 1n))
      .winnerIndex,
  ).toBe(0);
});

test("matches contract winner fixtures", async () => {
  expect(await calculateWinner(new Uint8Array(32).fill(0), 0n, 2n)).toEqual({
    randomValue: 10125002298327184428n,
    winnerIndex: 0,
  });
  expect(
    await calculateWinner(new Uint8Array(32).fill(1), 123456n, 100n),
  ).toEqual({ randomValue: 14809389532232907002n, winnerIndex: 2 });
  expect(await calculateWinner(new Uint8Array(32).fill(7), 42n, 8n)).toEqual({
    randomValue: 8343668469929381468n,
    winnerIndex: 4,
  });
  expect(
    await calculateWinner(
      new Uint8Array(32).fill(255),
      18446744073709551615n,
      4294967295n,
    ),
  ).toEqual({ randomValue: 14218936971049291118n, winnerIndex: 3496189253 });
});

test("names each bad input", () => {
  expect(() => selectWinnerFromEntropy(new Uint8Array(31), 2n)).toThrow(
    "Entropy must contain 32 bytes",
  );
  for (const tickets of [0n, 0x1_0000_0000n]) {
    expect(() => selectWinnerFromEntropy(new Uint8Array(32), tickets)).toThrow(
      "Ticket count must be a positive u32",
    );
  }
  expect(() => createWinnerSeed(new Uint8Array(31), 0n)).toThrow(
    "Secret must contain 32 bytes",
  );
  for (const slot of [-1n, 1n << 64n]) {
    expect(() => createWinnerSeed(new Uint8Array(32), slot)).toThrow(
      "Slot must fit in u64",
    );
  }
  expect(() =>
    selectWinnerFromEntropy(new Uint8Array(32).fill(255), 0xffff_ffffn),
  ).toThrow(
    "Unable to generate unbiased random number - game must be cancelled",
  );
});

test("the largest ticket count accepts every u64 but the maximum", () => {
  // 2^64 - 1 is a multiple of 2^32 - 1, so only the maximum value is rejected.
  const entropy = new Uint8Array(32).fill(255);
  // Only the last window, bytes 24 to 31, holds the changed byte.
  entropy[31] = 254;
  expect(selectWinnerFromEntropy(entropy, 0xffff_ffffn)).toEqual({
    randomValue: 0xfeff_ffff_ffff_ffffn,
    winnerIndex: Number(0xfeff_ffff_ffff_ffffn % 0xffff_ffffn),
  });
});

test("one ticket takes the first window, even the maximum value", () => {
  expect(selectWinnerFromEntropy(new Uint8Array(32).fill(255), 1n)).toEqual({
    randomValue: (1n << 64n) - 1n,
    winnerIndex: 0,
  });
});
