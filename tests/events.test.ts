import { describe, expect, test } from "bun:test";
import { getAddressDecoder, getAddressEncoder, address } from "@solana/kit";
import {
  decodeProgramEvent,
  EVENT_DISCRIMINATORS,
  LEGACY_EVENT_DISCRIMINATORS,
  getTrustedProgramData,
} from "../src/contracts/events/index.js";
const program = "11111111111111111111111111111111";
const other = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function completed() {
  const bytes = Buffer.alloc(100);
  bytes.set(EVENT_DISCRIMINATORS.GameCompleted);
  bytes.set(getAddressEncoder().encode(address(other)), 8);
  bytes.writeUInt32LE(2, 72);
  bytes.writeBigUInt64LE(0xffff_ffff_ffff_ffffn, 76);
  return bytes;
}
describe("shared Timba events", () => {
  test("preserves full u64 amounts and rejects truncated or extra fields", () => {
    const bytes = completed();
    expect(decodeProgramEvent(bytes)).toMatchObject({
      name: "GameCompleted",
      data: {
        gameKey: other,
        ticketsCount: 2,
        winnerAmount: 0xffff_ffff_ffff_ffffn,
      },
    });
    expect(() => decodeProgramEvent(bytes.subarray(0, 99))).toThrow();
    expect(() =>
      decodeProgramEvent(Buffer.concat([bytes, Buffer.alloc(1)])),
    ).toThrow();
    expect(decodeProgramEvent(new Uint8Array(8))).toBeNull();
  });
  test("supports legacy and current refund layouts under both names", () => {
    for (const discriminator of [
      LEGACY_EVENT_DISCRIMINATORS.PlayerRefunded,
      EVENT_DISCRIMINATORS.PlayerRefunded,
    ]) {
      for (const length of [104, 105, 137]) {
        const bytes = Buffer.alloc(length);
        bytes.set(discriminator);
        if (length === 137) {
          bytes[88] = 1;
          bytes.set(getAddressEncoder().encode(address(other)), 89);
        }
        expect(decodeProgramEvent(bytes)).toMatchObject({
          name: "PlayerRefunded",
          data: { movedParticipant: length === 137 ? other : null },
        });
      }
    }
    const invalid = Buffer.alloc(105);
    invalid.set(EVENT_DISCRIMINATORS.PlayerRefunded);
    invalid[88] = 2;
    expect(() => decodeProgramEvent(invalid)).toThrow();
  });
  test("decodes player joins and rejects joins with a truncated layout", () => {
    const bytes = Buffer.alloc(104);
    bytes.set(EVENT_DISCRIMINATORS.PlayerJoined);
    bytes.set(getAddressEncoder().encode(address(program)), 8);
    bytes.set(getAddressEncoder().encode(address(other)), 40);
    bytes.writeBigUInt64LE(0xffff_ffff_ffff_ffffn, 72);
    bytes.writeUInt32LE(3, 80);
    bytes.writeUInt32LE(2, 84);
    bytes.writeBigUInt64LE(999n, 88);
    bytes.writeBigUInt64LE(1_700_000_000n, 96);
    expect(decodeProgramEvent(bytes)).toEqual({
      name: "PlayerJoined",
      data: {
        gameKey: address(program),
        player: address(other),
        totalAmount: 0xffff_ffff_ffff_ffffn,
        ticketsCount: 3,
        ticketIndex: 2,
        lastSlot: 999n,
        timestamp: 1_700_000_000n,
      },
    });
    expect(() => decodeProgramEvent(bytes.subarray(0, 103))).toThrow(
      "Invalid Timba event length",
    );
  });
  test("filters CPI, unrelated, and unframed logs", () => {
    const data = `Program data: ${completed().toString("base64")}`;
    const logs = [
      data,
      `Program ${program} invoke [1]`,
      data,
      `Program ${other} invoke [2]`,
      data,
      `Program ${other} success`,
      data,
      `Program ${program} success`,
      data,
    ];
    expect(getTrustedProgramData(logs, program)).toHaveLength(2);
  });
  test("decodes v0.2 creation events under the current name", () => {
    const bytes = Buffer.alloc(146);
    bytes.set(LEGACY_EVENT_DISCRIMINATORS.GameCreated);
    expect(decodeProgramEvent(bytes)?.name).toBe("GameCreated");
  });
  test("rejects invalid created enum and boolean fields", () => {
    const bytes = Buffer.alloc(146);
    bytes.set(EVENT_DISCRIMINATORS.GameCreated);
    bytes[72] = 2;
    expect(() => decodeProgramEvent(bytes)).toThrow();
    bytes[72] = 0;
    bytes[129] = 2;
    expect(() => decodeProgramEvent(bytes)).toThrow();
  });
});

const addressBytes = (fill: number) => new Uint8Array(32).fill(fill);
const addressOf = (fill: number) =>
  getAddressDecoder().decode(addressBytes(fill));
function event(discriminator: readonly number[], length: number) {
  const bytes = Buffer.alloc(length);
  bytes.set(discriminator);
  return bytes;
}
describe("event fields", () => {
  test("decodes every field of each event", () => {
    const created = event(EVENT_DISCRIMINATORS.GameCreated, 146);
    created.set(addressBytes(1), 8);
    created.set(addressBytes(2), 40);
    created[72] = 1;
    created.writeBigUInt64LE(3n, 73);
    created.writeBigUInt64LE(4n, 81);
    created.writeUInt32LE(5, 89);
    created.writeUInt32LE(6, 93);
    created.set(addressBytes(7), 97);
    created[129] = 1;
    created.writeBigUInt64LE(8n, 130);
    created.writeBigUInt64LE(9n, 138);
    expect(decodeProgramEvent(created)).toEqual({
      name: "GameCreated",
      data: {
        gameKey: addressOf(1),
        creator: addressOf(2),
        gameType: "giveaway",
        ticketAmount: 3n,
        totalAmount: 4n,
        maxTickets: 5,
        minTickets: 6,
        tokenMint: addressOf(7),
        isPrivate: true,
        createdAt: 8n,
        timeout: 9n,
      },
    });
    created[72] = 0;
    created[129] = 0;
    expect(decodeProgramEvent(created)?.data).toMatchObject({
      gameType: "coinflip",
      isPrivate: false,
    });

    const completedEvent = event(EVENT_DISCRIMINATORS.GameCompleted, 100);
    completedEvent.set(addressBytes(1), 8);
    completedEvent.set(addressBytes(2), 40);
    completedEvent.writeUInt32LE(3, 72);
    completedEvent.writeBigUInt64LE(4n, 76);
    completedEvent.writeBigUInt64LE(5n, 84);
    completedEvent.writeBigUInt64LE(6n, 92);
    expect(decodeProgramEvent(completedEvent)).toEqual({
      name: "GameCompleted",
      data: {
        gameKey: addressOf(1),
        winner: addressOf(2),
        ticketsCount: 3,
        winnerAmount: 4n,
        feeAmount: 5n,
        timestamp: 6n,
      },
    });

    const closed = event(EVENT_DISCRIMINATORS.GameClosed, 48);
    closed.set(addressBytes(1), 8);
    closed.writeBigUInt64LE(2n, 40);
    expect(decodeProgramEvent(closed)).toEqual({
      name: "GameClosed",
      data: { gameKey: addressOf(1), timestamp: 2n },
    });

    const withdrawn = event(EVENT_DISCRIMINATORS.TokenFeeWithdrawn, 80);
    withdrawn.set(addressBytes(1), 8);
    withdrawn.set(addressBytes(2), 40);
    withdrawn.writeBigUInt64LE(3n, 72);
    expect(decodeProgramEvent(withdrawn)).toEqual({
      name: "TokenFeeWithdrawn",
      data: { operator: addressOf(1), tokenMint: addressOf(2), amount: 3n },
    });

    const operatorClosed = event(EVENT_DISCRIMINATORS.OperatorGameClosed, 128);
    operatorClosed.set(addressBytes(1), 8);
    operatorClosed.set(addressBytes(2), 40);
    operatorClosed.set(addressBytes(3), 72);
    operatorClosed.writeBigUInt64LE(4n, 104);
    operatorClosed.writeBigUInt64LE(5n, 112);
    operatorClosed.writeBigUInt64LE(6n, 120);
    expect(decodeProgramEvent(operatorClosed)).toEqual({
      name: "OperatorGameClosed",
      data: {
        gameKey: addressOf(1),
        creator: addressOf(2),
        operator: addressOf(3),
        refundedAmount: 4n,
        recoveredLamports: 5n,
        timestamp: 6n,
      },
    });
  });
  test("names the bad created field", () => {
    const created = event(EVENT_DISCRIMINATORS.GameCreated, 146);
    created[129] = 2;
    expect(() => decodeProgramEvent(created)).toThrow(
      "Invalid Timba event enum or boolean",
    );
  });
  test("decodes each refund layout field by field", () => {
    const head = (bytes: Buffer) => {
      bytes.set(addressBytes(1), 8);
      bytes.set(addressBytes(2), 40);
      bytes.writeBigUInt64LE(3n, 72);
      bytes.writeUInt32LE(4, 80);
      bytes.writeUInt32LE(5, 84);
      return bytes;
    };
    const membership = {
      gameKey: addressOf(1),
      player: addressOf(2),
      totalAmount: 3n,
      ticketsCount: 4,
      ticketIndex: 5,
    };
    const legacy = head(event(EVENT_DISCRIMINATORS.PlayerRefunded, 104));
    legacy.writeBigUInt64LE(6n, 88);
    legacy.writeBigUInt64LE(7n, 96);
    expect(decodeProgramEvent(legacy)).toEqual({
      name: "PlayerRefunded",
      data: {
        ...membership,
        movedParticipant: null,
        lastSlot: 6n,
        timestamp: 7n,
      },
    });
    const unmoved = head(event(EVENT_DISCRIMINATORS.PlayerRefunded, 105));
    unmoved.writeBigUInt64LE(6n, 89);
    unmoved.writeBigUInt64LE(7n, 97);
    expect(decodeProgramEvent(unmoved)).toEqual({
      name: "PlayerRefunded",
      data: {
        ...membership,
        movedParticipant: null,
        lastSlot: 6n,
        timestamp: 7n,
      },
    });
    const moved = head(event(EVENT_DISCRIMINATORS.PlayerRefunded, 137));
    moved[88] = 1;
    moved.set(addressBytes(8), 89);
    moved.writeBigUInt64LE(6n, 121);
    moved.writeBigUInt64LE(7n, 129);
    expect(decodeProgramEvent(moved)).toEqual({
      name: "PlayerRefunded",
      data: {
        ...membership,
        movedParticipant: addressOf(8),
        lastSlot: 6n,
        timestamp: 7n,
      },
    });
  });
  test("rejects a refund whose flag and length disagree", () => {
    for (const [flag, length] of [
      [2, 105],
      [1, 105],
      [0, 137],
      [0, 106],
      [1, 138],
    ] as const) {
      const bytes = event(EVENT_DISCRIMINATORS.PlayerRefunded, length);
      bytes[88] = flag;
      expect(() => decodeProgramEvent(bytes)).toThrow(
        "Invalid PlayerRefunded event",
      );
    }
  });
});

describe("trusted program data", () => {
  const payload = (length: number) =>
    `Program data: ${Buffer.alloc(length, 7).toString("base64")}`;
  const data = payload(9);
  const trusted = (logs: string[]) => getTrustedProgramData(logs, program);
  test("returns the decoded bytes", () => {
    expect(trusted([`Program ${program} invoke [1]`, data])).toEqual([
      new Uint8Array(Buffer.alloc(9, 7)),
    ]);
  });
  test("accepts only whole invocation lines", () => {
    for (const line of [
      `Program ${other} invoke [2] extra`,
      `log: Program ${other} invoke [2]`,
    ])
      expect(
        trusted([`Program ${program} invoke [1]`, line, data]),
      ).toHaveLength(1);
  });
  test("accepts depths from 1 to 64 only", () => {
    expect(trusted([`Program ${program} invoke [12]`, data])).toHaveLength(1);
    expect(trusted([`Program ${program} invoke [64]`, data])).toHaveLength(1);
    expect(trusted([`Program ${program} invoke [0]`, data])).toHaveLength(0);
    expect(trusted([`Program ${program} invoke [65]`, data])).toHaveLength(0);
    expect(
      trusted([`Program ${program} invoke [99999999999999999999]`, data]),
    ).toHaveLength(0);
  });
  test("an invocation replaces the frames at and below its depth", () => {
    expect(
      trusted([
        `Program ${program} invoke [1]`,
        `Program ${program} invoke [2]`,
        // The inner frame has no completion line, so the next frame replaces it.
        `Program ${other} invoke [2]`,
        `Program ${other} success`,
        `Program ${program} success`,
        data,
      ]),
    ).toHaveLength(0);
  });
  test("a completion pops only the frame it names", () => {
    expect(
      trusted([
        `Program ${program} invoke [1]`,
        `Program ${other} success`,
        data,
      ]),
    ).toHaveLength(1);
    expect(
      trusted([
        `Program ${program} invoke [1]`,
        `Program ${other} invoke [2]`,
        `log: Program ${other} success`,
        data,
      ]),
    ).toHaveLength(0);
    expect(
      trusted([
        `Program ${program} invoke [1]`,
        `Program ${other} invoke [2]`,
        `Program ${other} failed: custom program error: 0x1`,
        data,
      ]),
    ).toHaveLength(1);
  });
  test("skips lines that are not whole base64 program data", () => {
    expect(
      trusted([
        `Program ${program} invoke [1]`,
        "Program log: Instruction: Join",
        `x${data}`,
        `${data} x`,
        "Program data: AAAAAAAAAAA",
        "Program data: AAAAAAAAAAAA!",
        "Program data: ",
        payload(4),
      ]),
    ).toHaveLength(0);
  });
  test("accepts padded base64 of 8 bytes or more", () => {
    expect(
      trusted([
        `Program ${program} invoke [1]`,
        payload(8),
        payload(10),
        payload(11),
        payload(12),
        `Program data: ${Buffer.from("+/+/+/+/+/+/", "base64").toString("base64")}`,
      ]).map((bytes) => bytes.length),
    ).toEqual([8, 10, 11, 12, 9]);
  });
});
