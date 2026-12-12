import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as viem from "viem";
import {
  concatHex,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  numberToHex,
  parseAbiParameters,
  toEventSelector,
  toFunctionHash,
  toFunctionSelector,
  zeroAddress,
  type AbiFunction,
  type Address,
  type Hex,
} from "viem";
import {
  timbaAbi,
  creationDigest,
  privateJoinDigest,
  gameIdFor,
  commitmentFor,
  calculateEvmWinner,
  createGameTransaction,
  joinGameTransaction,
  refundPlayerTransaction,
  completeGameTransaction,
  closeGameTransaction,
  selectEvmWinnerFromEntropy,
  decodeEvmGameEvent,
  type CreateGameRequest,
  evmArtifactSource,
  timbaAbiJson,
} from "../src/evm/v0.1.0/index.js";
import type { EvmDeployment } from "../src/evm/index.js";
import vector from "./fixtures/evm-client-v1.json" with { type: "json" };

const deployment: EvmDeployment = {
  version: "0.1.0",
  chainId: Number(vector.chainId),
  address: vector.proxy as Address,
};
const request: CreateGameRequest = {
  creator: vector.creator as Address,
  token: vector.token as Address,
  gameType: 0,
  amount: 123n,
  minPlayers: 2,
  maxPlayers: 3,
  timeout: 100,
  isPrivate: false,
  commitment: vector.commitment as Hex,
  nonce: 0n,
  deadline: 2000n,
};
const id = vector.gameId as Hex,
  secret = vector.secret as Hex,
  player = vector.player as Address;

test("matches Solidity-generated domain, signing and winner vectors", () => {
  expect(creationDigest(deployment, request)).toBe(
    vector.creationDigest as Hex,
  );
  expect(privateJoinDigest(deployment, id, player, 2000n)).toBe(
    vector.joinDigest as Hex,
  );
  expect(gameIdFor(deployment, request.creator, 0n)).toBe(id);
  expect(commitmentFor(secret)).toBe(vector.commitment as Hex);
  expect(
    calculateEvmWinner(deployment, id, secret, request.commitment, 42n, 2)
      .winnerIndex,
  ).toBe(Number(vector.winnerIndex));
});
test("matches Solidity calldata for every game action", () => {
  expect(createGameTransaction(deployment, request, "0x1234", true).data).toBe(
    vector.createCalldata as Hex,
  );
  expect(
    joinGameTransaction(deployment, id, {
      signature: "0x1234",
      deadline: 2000n,
    }).data,
  ).toBe(vector.joinCalldata as Hex);
  expect(refundPlayerTransaction(deployment, id, player).data).toBe(
    vector.refundCalldata as Hex,
  );
  expect(completeGameTransaction(deployment, id, secret).data).toBe(
    vector.completeCalldata as Hex,
  );
  expect(closeGameTransaction(deployment, id).data).toBe(
    vector.closeCalldata as Hex,
  );
  expect(
    createGameTransaction(deployment, request, "0x1234", true),
  ).toMatchObject({ to: deployment.address, chainId: 8453, value: 0n });
});
test("binds signatures to network, deployment and every signed request field", () => {
  const digest = creationDigest(deployment, request);
  expect(creationDigest({ ...deployment, chainId: 4663 }, request)).not.toBe(
    digest,
  );
  expect(creationDigest({ ...deployment, address: player }, request)).not.toBe(
    digest,
  );
  for (const patch of [
    { creator: player },
    { token: player },
    { gameType: 1 },
    { amount: 124n },
    { minPlayers: 1 },
    { maxPlayers: 4 },
    { timeout: 101 },
    { isPrivate: true },
    { commitment: secret },
    { nonce: 1n },
    { deadline: 2001n },
  ])
    expect(creationDigest(deployment, { ...request, ...patch })).not.toBe(
      digest,
    );
  expect(() =>
    creationDigest({ ...deployment, chainId: 0 }, request),
  ).toThrow();
  expect(() =>
    creationDigest(deployment, { ...request, amount: -1n }),
  ).toThrow();
  expect(() =>
    calculateEvmWinner(deployment, id, secret, secret, 42n, 2),
  ).toThrow("Invalid reveal");
});
test("handles rejection sampling and enforces native input bounds", () => {
  const zero = ("0x" + "00".repeat(32)) as Hex;
  expect(selectEvmWinnerFromEntropy(zero, 1)).toEqual({
    randomValue: 0n,
    winnerIndex: 0,
  });
  const selected = selectEvmWinnerFromEntropy(zero, 3);
  expect(selected.randomValue).not.toBe(0n); // zero is below 2^256 mod 3
  expect(selected.winnerIndex).toBeGreaterThanOrEqual(0);
  expect(selected.winnerIndex).toBeLessThan(3);
  expect(selectEvmWinnerFromEntropy(zero, 315).winnerIndex).toBeLessThan(315);
  for (const count of [0, -1, 316, 1.5, Number.NaN])
    expect(() => selectEvmWinnerFromEntropy(zero, count)).toThrow(
      "Participant count must be between 1 and 315",
    );
  const word = "ab".repeat(32);
  for (const entropy of [
    "0x12",
    `0x${"zz".repeat(32)}`,
    `0x${word}00`,
    `zz0x${word}`,
    `0x${word}zz`,
  ] as Hex[]) {
    expect(() => selectEvmWinnerFromEntropy(entropy, 2)).toThrow(
      "Entropy must be 32 bytes",
    );
    expect(() => commitmentFor(entropy)).toThrow("Secret must be 32 bytes");
  }
  expect(() =>
    calculateEvmWinner(deployment, id, secret, request.commitment, -1n, 2),
  ).toThrow();
});
test("ABI and typed export match the pinned artifact", () => {
  expect(JSON.stringify(timbaAbi)).toBe(JSON.stringify(timbaAbiJson));
  const content = readFileSync(
    new URL("../src/evm/v0.1.0/timba.json", import.meta.url),
  );
  expect(createHash("sha256").update(content).digest("hex")).toBe(
    evmArtifactSource.abiSha256,
  );
});
function log(topics: Hex[], data: Hex) {
  return { chainId: 8453, address: deployment.address, topics, data };
}
test("decodes all EVM lifecycle events without inventing missing fields", () => {
  const created = decodeEvmGameEvent(
    deployment,
    log(
      encodeEventTopics({
        abi: timbaAbi,
        eventName: "GameCreated",
        args: { gameId: id, creator: request.creator },
      }) as Hex[],
      encodeAbiParameters(
        [
          {
            type: "tuple",
            components: timbaAbi.find(
              (x) => x.type === "function" && x.name === "createGame",
            )!.inputs[0].components,
          },
          { type: "uint64" },
        ],
        [request, 1100n],
      ),
    ),
  );
  expect(created).toMatchObject({
    kind: "created",
    ticketAmount: 123n,
    totalAmount: 0n,
    expiresAt: 1100n,
  });
  expect(
    decodeEvmGameEvent(
      deployment,
      log(
        encodeEventTopics({
          abi: timbaAbi,
          eventName: "PlayerJoined",
          args: { gameId: id, player },
        }) as Hex[],
        encodeAbiParameters(parseAbiParameters("uint256,uint256"), [1n, 42n]),
      ),
    ),
  ).toMatchObject({ kind: "joined", index: 1, amount: null });
  expect(
    decodeEvmGameEvent(
      deployment,
      log(
        encodeEventTopics({
          abi: timbaAbi,
          eventName: "PlayerRefunded",
          args: { gameId: id, player },
        }) as Hex[],
        encodeAbiParameters(parseAbiParameters("uint256,uint256,address"), [
          123n,
          1n,
          zeroAddress,
        ]),
      ),
    ),
  ).toMatchObject({
    kind: "refunded",
    index: 1,
    movedParticipant: null,
    amount: 123n,
  });
  const mover = "0x00000000000000000000000000000000000000aa";
  expect(
    decodeEvmGameEvent(
      deployment,
      log(
        encodeEventTopics({
          abi: timbaAbi,
          eventName: "PlayerRefunded",
          args: { gameId: id, player },
        }) as Hex[],
        encodeAbiParameters(parseAbiParameters("uint256,uint256,address"), [
          123n,
          1n,
          mover,
        ]),
      ),
    ),
  ).toMatchObject({ kind: "refunded", movedParticipant: getAddress(mover) });
  expect(
    decodeEvmGameEvent(
      deployment,
      log(
        encodeEventTopics({
          abi: timbaAbi,
          eventName: "GameCompleted",
          args: { gameId: id, winner: player },
        }) as Hex[],
        encodeAbiParameters(parseAbiParameters("uint256,uint256,bytes32"), [
          244n,
          2n,
          secret,
        ]),
      ),
    ),
  ).toMatchObject({
    kind: "completed",
    winner: player,
    prize: 244n,
    fee: 2n,
    secret,
  });
  expect(
    decodeEvmGameEvent(
      deployment,
      log(
        encodeEventTopics({
          abi: timbaAbi,
          eventName: "GameClosed",
          args: { gameId: id, creator: request.creator },
        }) as Hex[],
        encodeAbiParameters(parseAbiParameters("uint256"), [123n]),
      ),
    ),
  ).toMatchObject({ kind: "closed", refundAmount: 123n, closedBy: null });
});
test("ignores other emitters and rejects wrong-chain, removed and malformed logs", () => {
  const topics = encodeEventTopics({
    abi: timbaAbi,
    eventName: "GameClosed",
    args: { gameId: id, creator: request.creator },
  }) as Hex[];
  const valid = log(
    topics,
    encodeAbiParameters(parseAbiParameters("uint256"), [0n]),
  );
  expect(
    decodeEvmGameEvent(deployment, { ...valid, address: player }),
  ).toBeNull();
  expect(() =>
    decodeEvmGameEvent(deployment, { ...valid, chainId: 1 }),
  ).toThrow("Log belongs to another chain");
  expect(() =>
    decodeEvmGameEvent(deployment, { ...valid, removed: true }),
  ).toThrow("Removed log requires rollback");
  const unknownTopic = ("0x" + "11".repeat(32)) as Hex;
  expect(
    decodeEvmGameEvent(deployment, { ...valid, topics: [unknownTopic] }),
  ).toBeNull();
  expect(() =>
    decodeEvmGameEvent(deployment, { ...valid, data: "0x" }),
  ).toThrow();
  expect(decodeEvmGameEvent(deployment, { ...valid, topics: [] })).toBeNull();
  expect(
    decodeEvmGameEvent(deployment, {
      ...valid,
      topics: [viem.keccak256("0xdeadbeef")],
    }),
  ).toBeNull();
});
test("gives up after 32 rejected rounds like the contract", () => {
  const zero = ("0x" + "00".repeat(32)) as Hex;
  // Every rehash stays below 2^256 mod 3, which real keccak output never does.
  const keccak = spyOn(viem, "keccak256").mockReturnValue(zero);
  try {
    expect(() => selectEvmWinnerFromEntropy(zero, 3)).toThrow(
      "Unable to generate unbiased randomness",
    );
    expect(keccak).toHaveBeenCalledTimes(32);
    expect(keccak.mock.calls[31]?.[0]).toBe(
      encodeAbiParameters(parseAbiParameters("bytes32,uint256"), [zero, 31n]),
    );
  } finally {
    keccak.mockRestore();
  }
  expect(selectEvmWinnerFromEntropy(zero, 3).randomValue).not.toBe(0n);
});
test("ignores contract events that are not tied to a game", () => {
  const ownership = log(
    encodeEventTopics({
      abi: timbaAbi,
      eventName: "OwnershipTransferred",
      args: { previousOwner: request.creator, newOwner: player },
    }) as Hex[],
    "0x",
  );
  expect(decodeEvmGameEvent(deployment, ownership)).toBeNull();
  const initialized = log(
    encodeEventTopics({ abi: timbaAbi, eventName: "Initialized" }) as Hex[],
    encodeAbiParameters(parseAbiParameters("uint64"), [1n]),
  );
  expect(decodeEvmGameEvent(deployment, initialized)).toBeNull();
});
test("ignores game events the normalizer does not know yet", () => {
  const topics = encodeEventTopics({
    abi: timbaAbi,
    eventName: "GameClosed",
    args: { gameId: id, creator: request.creator },
  }) as Hex[];
  // Simulates a future ABI revision adding another game-scoped event.
  const decode = spyOn(viem, "decodeEventLog").mockReturnValue({
    eventName: "GameRenamed",
    args: { gameId: id },
  } as unknown as ReturnType<typeof viem.decodeEventLog>);
  try {
    expect(decodeEvmGameEvent(deployment, log(topics, "0x"))).toBeNull();
    expect(decode).toHaveBeenCalledTimes(1);
  } finally {
    decode.mockRestore();
  }
});
test("rejects unsupported deployments and unknown created game types", () => {
  expect(() =>
    creationDigest(
      { ...deployment, version: "0.2.0" } as unknown as EvmDeployment,
      request,
    ),
  ).toThrow("Unsupported EVM contract version");
  expect(() =>
    decodeEvmGameEvent(
      deployment,
      log(
        encodeEventTopics({
          abi: timbaAbi,
          eventName: "GameCreated",
          args: { gameId: id, creator: request.creator },
        }) as Hex[],
        encodeAbiParameters(
          [
            {
              type: "tuple",
              components: timbaAbi.find(
                (x) => x.type === "function" && x.name === "createGame",
              )!.inputs[0].components,
            },
            { type: "uint64" },
          ],
          [{ ...request, gameType: 2 }, 1100n],
        ),
      ),
    ),
  ).toThrow("Unknown game type");
});

test("ignores EIP712DomainChanged, whose decoded arguments are undefined", () => {
  const topics = encodeEventTopics({
    abi: timbaAbi,
    eventName: "EIP712DomainChanged",
  });
  const topic = topics[0];
  if (!topic) throw new Error("Expected the EIP712DomainChanged selector");
  const event = viem.decodeEventLog({
    abi: timbaAbi,
    data: "0x",
    topics: [topic],
  });
  expect(event.args).toBeUndefined();
  expect(decodeEvmGameEvent(deployment, log(topics as Hex[], "0x"))).toBeNull();
});

test("a chain ID is a safe integer from 1 up", () => {
  for (const chainId of [1, 8453, Number.MAX_SAFE_INTEGER])
    expect(creationDigest({ ...deployment, chainId }, request)).toMatch(
      /^0x[0-9a-f]{64}$/,
    );
  for (const chainId of [
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    let message = "";
    try {
      creationDigest({ ...deployment, chainId }, request);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("Invalid EVM chain ID");
  }
});

test("a public join sends deadline 0 and an empty signature", () => {
  const word = (value: number) => numberToHex(value, { size: 32 });
  expect(joinGameTransaction(deployment, id).data).toBe(
    concatHex([
      toFunctionSelector("joinGame(bytes32,uint256,bytes)"),
      id,
      word(0), // deadline
      word(0x60), // where the signature starts
      word(0), // signature length
    ]),
  );
});

test("ignores logs whose first topic is a Timba function or error, not an event", () => {
  const events = new Set<Hex>(
    timbaAbi
      .filter((item) => item.type === "event")
      .map((item) => toEventSelector(item)),
  );
  const others = timbaAbi.filter(
    (item) => item.type === "function" || item.type === "error",
  );
  expect(events.size).toBe(14);
  expect(others.length).toBe(59);
  for (const item of others) {
    // The same hash an event with this name and these inputs would have.
    const topic = toFunctionHash(item as unknown as AbiFunction);
    expect(events.has(topic)).toBe(false);
    expect(decodeEvmGameEvent(deployment, log([topic], "0x"))).toBeNull();
  }
});
