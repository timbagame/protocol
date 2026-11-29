import { describe, expect, test } from "bun:test";
import { AccountRole, address } from "@solana/kit";
import {
  GameType as GameTypeV020,
  findGameTokenPda,
  getInitializeGameInstructionDataDecoder,
} from "../src/contracts/v0.2.0/generated/index.js";
import {
  findGamePda,
  findGameVaultPda,
  getCreateGameInstructionDataDecoder,
} from "../src/contracts/v0.3.0/generated/index.js";
const PROGRAM_ID = address("11111111111111111111111111111111");
const getGameTokenPDA = async (tokenMint: ReturnType<typeof address>) =>
  (await findGameTokenPda({ tokenMint }, { programAddress: PROGRAM_ID }))[0];
const getGameVaultPDA = async (tokenMint: ReturnType<typeof address>) =>
  (await findGameVaultPda({ tokenMint }, { programAddress: PROGRAM_ID }))[0];
const TIMBA_MINT = address("So11111111111111111111111111111111111111112");
import { buildCreateGamePlan } from "../src/solana/plans/create-game.js";
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
} from "../src/solana/plans/token-program.js";
import {
  deserializeGame,
  serializeGame,
} from "../src/solana/plans/serialized-game.js";

const common = {
  creator: address("HGBiGfyR9GF36J4SMPjxsRkFuwYNuNYuzdCjgR4aw4FC"),
  tokenMint: TIMBA_MINT,
  type: "coinflip" as const,
  amount: 1_000_000n,
  minPlayers: 2,
  maxPlayers: 4,
  timeoutSeconds: 1_800n,
  randomHash: Buffer.alloc(32, 7),
  oracleOperator: address("4oRdwjBqMGjhh5octi4BLvtNGCgWdJDMv3bBr9Jpi5V8"),
};

function instructionData<T>(
  instructions: readonly { readonly data?: T }[],
  index: number,
): T {
  const data = instructions[index]?.data;
  if (data === undefined) throw new Error(`Instruction ${index} has no data`);
  return data;
}

describe("create game plans", () => {
  test("uses the v0.3 oracle operator and shared vault", async () => {
    const plan = await buildCreateGamePlan(common, "0.3.0", PROGRAM_ID);
    const initialize = plan.instructions[2]!;
    const gameVault = await getGameVaultPDA(common.tokenMint);
    const vaultTokenAccount = await getAssociatedTokenAddress(
      common.tokenMint,
      gameVault,
      true,
      TOKEN_PROGRAM_ID,
    );
    const legacyGameToken = await getGameTokenPDA(common.tokenMint);

    expect(plan.instructions).toHaveLength(3);
    expect(plan.instructions[1]?.accounts?.[1]?.address).toBe(
      vaultTokenAccount,
    );
    expect(plan.instructions[1]?.accounts?.[2]?.address).toBe(gameVault);
    expect(initialize.accounts).toHaveLength(10);
    expect(initialize.accounts?.[2]?.role).toBe(AccountRole.READONLY);
    expect(initialize.accounts?.[3]?.address).toBe(common.oracleOperator);
    expect(initialize.accounts?.[3]?.role).toBe(AccountRole.READONLY_SIGNER);
    expect(initialize.accounts?.[4]?.address).toBe(common.tokenMint);
    expect(
      initialize.accounts?.some(
        (account) => account.address === legacyGameToken,
      ),
    ).toBeFalse();
    expect(initialize.programAddress).toBe(PROGRAM_ID);
    expect(initialize.data).toHaveLength(66);
  });

  test("encodes the v0.3 game type from the requested type", async () => {
    const coinflip = await buildCreateGamePlan(common, "0.3.0", PROGRAM_ID);
    const giveaway = await buildCreateGamePlan(
      { ...common, type: "giveaway" },
      "0.3.0",
      PROGRAM_ID,
    );
    const coinflipData = coinflip.instructions[2]!.data!;
    const giveawayData = giveaway.instructions[2]!.data!;
    const differing = [...coinflipData.keys()].filter(
      (index) => coinflipData[index] !== giveawayData[index],
    );
    expect(differing).toHaveLength(1);
    expect(coinflipData[differing[0]!]).toBe(0);
    expect(giveawayData[differing[0]!]).toBe(1);
  });

  test("rejects oracle commitments that are not 32 bytes", async () => {
    for (const length of [0, 31, 33]) {
      await expect(
        buildCreateGamePlan(
          { ...common, randomHash: Buffer.alloc(length, 7) },
          "0.3.0",
          PROGRAM_ID,
        ),
      ).rejects.toThrow("Oracle commitment must be 32 bytes");
    }
  });

  test("uses the v0.2 GameToken initialization account", async () => {
    const plan = await buildCreateGamePlan(common, "0.2.0", PROGRAM_ID);
    const initialize = plan.instructions[1]!;
    const gameToken = await getGameTokenPDA(common.tokenMint);
    expect(plan.instructions).toHaveLength(2);
    expect(initialize.accounts).toHaveLength(12);
    expect(initialize.accounts?.[5]?.address).toBe(gameToken);
  });

  test("derives the game from the given program and creates public games", async () => {
    const [game] = await findGamePda(
      { randomHash: common.randomHash },
      { programAddress: PROGRAM_ID },
    );
    for (const type of ["coinflip", "giveaway"] as const) {
      const v020 = await buildCreateGamePlan(
        { ...common, type },
        "0.2.0",
        PROGRAM_ID,
      );
      expect(v020.game).toBe(game);
      expect(
        getInitializeGameInstructionDataDecoder().decode(
          instructionData(v020.instructions, 1),
        ),
      ).toMatchObject({
        gameType:
          type === "coinflip" ? GameTypeV020.Coinflip : GameTypeV020.Giveaway,
        isPrivate: false,
      });
      const v030 = await buildCreateGamePlan(
        { ...common, type },
        "0.3.0",
        PROGRAM_ID,
      );
      expect(v030.game).toBe(game);
      expect(
        getCreateGameInstructionDataDecoder().decode(
          instructionData(v030.instructions, 2),
        ),
      ).toMatchObject({ isPrivate: false });
    }
  });
});

test("round-trips game account bigint fields for transport", () => {
  const game = {
    address: "game-address",
    creator: "creator-address",
    type: "giveaway" as const,
    tokenMint: "mint-address",
    stakeAmount: 123_456n,
    prizeAmount: 234_567n,
    currentPlayers: 2,
    minPlayers: 2,
    maxPlayers: 4,
    isPrivate: true,
    createdAt: 1_700_000_000,
    expiresAt: 1_700_003_600,
    creationSignature: "signature",
    lastSlot: 987_654n,
    participantAddresses: ["player-one", "player-two"],
  };

  const serialized = serializeGame(game);
  expect(serialized.stakeAmount).toBe("123456");
  expect(serialized.prizeAmount).toBe("234567");
  expect(serialized.lastSlot).toBe("987654");
  expect(deserializeGame(serialized)).toEqual({
    ...game,
    creationSignature: "",
  });
});
