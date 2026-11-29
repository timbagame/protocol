import { describe, expect, test } from "bun:test";
import { getBase58Decoder } from "@solana/kit";
import { z } from "zod";
import {
  Base64TransactionSchema,
  ApiErrorSchema,
  Hex32Schema,
  ProtocolHttpError,
  ProtocolResponseError,
  SimpleApiErrorSchema,
  SolanaAddressSchema,
  SolanaSignatureSchema,
  U64StringSchema,
  createRestClient,
  defineEndpoint,
  expectStatus,
} from "../src/common/index.js";
import {
  CreationPolicyRejectionSchema,
  GenerateHashRequestSchema,
  GenerateHashResponseSchema,
  SignGameTransactionRequestSchema,
  TokenPoliciesResponseSchema,
  TokenPolicySchema,
  oracleContract,
} from "../src/oracle/index.js";
import {
  GameByKeyQuerySchema,
  HistoricalGameEventPageSchema,
  IndexerGamesResponseSchema,
  IndexerStatsResponseSchema,
  LatestGamesQuerySchema,
  indexerContract,
} from "../src/indexer/index.js";
import {
  CreateGameRequestSchema,
  GameAddressParamsSchema,
  PrepareGameResponseSchema,
  VerifyGameParamsSchema,
  webContract,
} from "../src/web/index.js";

const ADDRESS = "32Jr4JnXWvqq9GqPQynkooHsszaucUUvZfNLh2hdX2L5";
const OTHER_ADDRESS = "11111111111111111111111111111111";
const SIGNATURE = "1".repeat(64);
const NONZERO_SIGNATURE =
  "2tPC5XVkNxEfErA7gF5Z1Pz9GWubEGEg7QtNCnBx6WHPzfQ5y3Pxz1E8ppK88topdba7h1FAp4CLUyeLfsqFVY9a";
const SERVICE = {
  timestamp: "2026-08-25T12:00:00.000Z",
  service: {
    name: "oracle-api",
    version: "1.0.0",
    environment: "test",
    uptime: 1,
  },
};

describe("oracle endpoint declarations", () => {
  test("declares auth and rate-limit responses for every protected endpoint", () => {
    for (const endpoint of Object.values(oracleContract)) {
      if (!endpoint.authenticated) continue;
      expect(endpoint.responses[401]).toBe(ApiErrorSchema);
      expect(endpoint.responses[429]).toBe(ApiErrorSchema);
    }
  });

  test("declares internal signing failures as shaped API errors", () => {
    expect(oracleContract.signGameTransaction.responses[500]).toBe(
      ApiErrorSchema,
    );
  });

  test("declares a protected token-policy endpoint", () => {
    expect(oracleContract.tokenPolicies.method).toBe("GET");
    expect(oracleContract.tokenPolicies.path).toBe("/token-policies");
    expect(oracleContract.tokenPolicies.authenticated).toBe(true);
    expect(oracleContract.tokenPolicies.responses[200]).toBe(
      TokenPoliciesResponseSchema,
    );
  });

  test("keeps generic signing errors and declares typed policy rejections", () => {
    expect(oracleContract.signGameTransaction.responses[400]).toBe(
      ApiErrorSchema,
    );
    expect(oracleContract.signGameTransaction.responses[422]).toBe(
      CreationPolicyRejectionSchema,
    );
    expect(oracleContract.signGameTransaction.responses[503]).toBe(
      ApiErrorSchema,
    );
  });
});

describe("common wire values", () => {
  test("accepts addresses that decode to exactly 32 bytes", () => {
    expect(String(SolanaAddressSchema.parse(ADDRESS))).toBe(ADDRESS);
    expect(String(SolanaAddressSchema.parse(OTHER_ADDRESS))).toBe(
      OTHER_ADDRESS,
    );
    expect(() => SolanaAddressSchema.parse("not a public key")).toThrow();
    expect(() => SolanaAddressSchema.parse("z".repeat(44))).toThrow();
    expect(() => SolanaAddressSchema.parse("2".repeat(32))).toThrow();
    expect(() => SolanaAddressSchema.parse("z".repeat(100_000))).toThrow();
  });

  test("accepts signatures that decode to exactly 64 bytes", () => {
    expect(String(SolanaSignatureSchema.parse(SIGNATURE))).toBe(SIGNATURE);
    expect(String(SolanaSignatureSchema.parse(NONZERO_SIGNATURE))).toBe(
      NONZERO_SIGNATURE,
    );
    expect(() => SolanaSignatureSchema.parse("2".repeat(64))).toThrow();
    expect(() => SolanaSignatureSchema.parse("z".repeat(128))).toThrow();
    expect(() => SolanaSignatureSchema.parse("0".repeat(64))).toThrow();
    expect(() => SolanaSignatureSchema.parse("z".repeat(100_000))).toThrow();
  });

  test("bounds u64 decimal strings", () => {
    expect(String(U64StringSchema.parse("0"))).toBe("0");
    expect(String(U64StringSchema.parse("1"))).toBe("1");
    expect(String(U64StringSchema.parse("18446744073709551615"))).toBe(
      "18446744073709551615",
    );
    expect(() => U64StringSchema.parse("18446744073709551616")).toThrow();
    expect(() => U64StringSchema.parse("9".repeat(100_000))).toThrow();
    expect(() => U64StringSchema.parse("not-a-number")).toThrow();
    expect(() => U64StringSchema.parse("01")).toThrow();
  });

  test("accepts base64 and rejects arbitrary transaction text", () => {
    expect(String(Base64TransactionSchema.parse("AQIDBA=="))).toBe("AQIDBA==");
    expect(() => Base64TransactionSchema.parse("***")).toThrow();
  });

  test("decodes base58 to count bytes, with each leading 1 as a zero byte", () => {
    const base58 = getBase58Decoder();
    const bytes = (first: number[]) =>
      Uint8Array.from({ length: 32 }, (_, index) => first[index] ?? 0x5a);
    // A top byte below 0x10 has an odd number of hex digits.
    for (const address of [
      base58.decode(bytes([0x01])),
      base58.decode(bytes([0, 0, 0x07])),
    ]) {
      expect(String(SolanaAddressSchema.parse(address))).toBe(address);
    }
    // Characters outside the alphabet, where the rest would decode to 32 bytes.
    for (const character of ["0", "O", "I", "l", " "]) {
      expect(
        SolanaAddressSchema.safeParse(ADDRESS.slice(0, -1) + character).success,
      ).toBe(false);
    }
    expect(
      SolanaAddressSchema.safeParse("2".repeat(32)).error?.issues,
    ).toMatchObject([
      { code: "custom", message: "Solana address must decode to 32 bytes" },
    ]);
    expect(
      SolanaSignatureSchema.safeParse("2".repeat(64)).error?.issues,
    ).toMatchObject([
      { code: "custom", message: "Solana signature must decode to 64 bytes" },
    ]);
  });

  test("rejects very long base58 text without decoding it", () => {
    const started = performance.now();
    expect(SolanaAddressSchema.safeParse("z".repeat(100_000)).success).toBe(
      false,
    );
    expect(SolanaSignatureSchema.safeParse("z".repeat(100_000)).success).toBe(
      false,
    );
    // Decoding both takes seconds; the length check takes under a millisecond.
    expect(performance.now() - started).toBeLessThan(250);
  });

  test("accepts exactly 64 hex digits", () => {
    const hex = "aB".repeat(32);
    expect(String(Hex32Schema.parse(hex))).toBe(hex);
    expect(() => Hex32Schema.parse(`z${"a".repeat(63)}`)).toThrow();
    expect(() => Hex32Schema.parse(`${"a".repeat(63)}z`)).toThrow();
  });

  test("names the u64 overflow", () => {
    expect(
      U64StringSchema.safeParse("18446744073709551616").error?.issues,
    ).toMatchObject([{ code: "custom", message: "Value exceeds u64" }]);
  });
});

describe("typed REST client", () => {
  const contract = {
    update: defineEndpoint({
      method: "POST",
      path: "/games/:gameId",
      authenticated: true,
      params: z.strictObject({ gameId: z.string().min(1) }),
      query: z.strictObject({ fresh: z.boolean() }),
      body: z.strictObject({ amount: z.number().int().positive() }),
      responses: {
        200: z.object({ success: z.literal(true), amount: z.number() }),
        400: z.object({ error: z.string() }),
      },
    }),
  } as const;

  test("builds and validates requests and responses from one contract", async () => {
    const requests: Request[] = [];
    const client = createRestClient(contract, {
      baseUrl: "https://service.test/root/",
      headers: { "X-Client": "protocol-test" },
      getHeaders: (endpoint) =>
        endpoint.authenticated
          ? { Authorization: "Bearer synthetic-token" }
          : {},
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return Response.json({ success: true, amount: 7 });
      },
    });

    const result = await client.update({
      params: { gameId: "game / one" },
      query: { fresh: true },
      body: { amount: 7 },
      request: { cache: "no-store" },
    });
    const success = expectStatus(result, 200);

    expect(success.data.amount).toBe(7);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://service.test/root/games/game%20%2F%20one?fresh=true",
    );
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.headers.get("authorization")).toBe(
      "Bearer synthetic-token",
    );
    expect(requests[0]?.headers.get("x-client")).toBe("protocol-test");
    expect(requests[0]?.headers.get("accept")).toBe("application/json");
    expect(requests[0]?.headers.get("content-type")).toBe("application/json");
    expect(await requests[0]?.json()).toEqual({ amount: 7 });
  });

  test("requires a base URL", () => {
    expect(() => createRestClient(contract, { baseUrl: " " })).toThrow(
      new TypeError("baseUrl must not be empty"),
    );
  });

  test("builds URLs from numbers, paths without a leading slash and loose queries", async () => {
    const requests: Request[] = [];
    const loose = {
      list: defineEndpoint({
        method: "GET",
        authenticated: false,
        path: "games/:id/list",
        params: z.strictObject({ id: z.number() }),
        query: z.record(z.string(), z.unknown()),
        responses: { 200: z.unknown() },
      }),
      nullParams: defineEndpoint({
        method: "GET",
        authenticated: false,
        path: "/games/:id",
        params: z.null(),
        responses: { 200: z.unknown() },
      }),
      nullQuery: defineEndpoint({
        method: "GET",
        authenticated: false,
        path: "/games",
        query: z.null(),
        responses: { 200: z.unknown() },
      }),
    } as const;
    const client = createRestClient(loose, {
      baseUrl: "https://service.test/",
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return Response.json(null);
      },
    });

    await client.list({
      params: { id: 7 },
      query: { skip: undefined, none: null, s: "x", n: 2, b: false },
    });
    await client.nullQuery({ query: null });
    expect(requests.map((request) => request.url)).toEqual([
      "https://service.test/games/7/list?s=x&n=2&b=false",
      "https://service.test/games",
    ]);
    expect(requests[0]?.headers.get("accept")).toBe("application/json");
    expect(requests[0]?.headers.get("content-type")).toBeNull();
    expect(requests[0]?.body).toBeNull();
    await expect(client.nullParams({ params: null })).rejects.toThrow(
      "Missing path parameter: id",
    );
  });

  test("layers per-request headers between client defaults and endpoint headers", async () => {
    const requests: Request[] = [];
    const client = createRestClient(contract, {
      baseUrl: "https://service.test",
      headers: { "X-Client": "default", "X-Trace": "default" },
      getHeaders: () => ({ Authorization: "Bearer endpoint" }),
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return Response.json({ success: true, amount: 1 });
      },
    });

    await client.update({
      params: { gameId: "game" },
      query: { fresh: false },
      body: { amount: 1 },
      request: {
        headers: {
          "X-Trace": "per-request",
          Authorization: "Bearer caller",
        },
      },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.get("x-client")).toBe("default");
    expect(requests[0]?.headers.get("x-trace")).toBe("per-request");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer endpoint");
  });

  test("rejects invalid input before making a request", async () => {
    let called = false;
    const client = createRestClient(contract, {
      baseUrl: "https://service.test",
      fetch: async () => {
        called = true;
        return Response.json({ success: true, amount: 1 });
      },
    });

    await expect(
      client.update({
        params: { gameId: "game" },
        query: { fresh: true },
        body: { amount: 0 },
      }),
    ).rejects.toThrow();
    expect(called).toBe(false);
  });

  test("returns typed declared errors and can require a success status", async () => {
    const client = createRestClient(contract, {
      baseUrl: "https://service.test",
      fetch: async () =>
        Response.json({ error: "invalid amount" }, { status: 400 }),
    });
    const result = await client.update({
      params: { gameId: "game" },
      query: { fresh: false },
      body: { amount: 1 },
    });

    expect(result.status).toBe(400);
    if (result.status === 400) expect(result.data.error).toBe("invalid amount");
    expect(() => expectStatus(result, 200)).toThrow(ProtocolHttpError);
  });

  test("rejects undeclared statuses and malformed declared responses", async () => {
    const unexpected = createRestClient(contract, {
      baseUrl: "https://service.test",
      fetch: async () => Response.json({ error: "busy" }, { status: 503 }),
    });
    await expect(
      unexpected.update({
        params: { gameId: "game" },
        query: { fresh: false },
        body: { amount: 1 },
      }),
    ).rejects.toBeInstanceOf(ProtocolHttpError);
    await expect(
      unexpected.update({
        params: { gameId: "game" },
        query: { fresh: false },
        body: { amount: 1 },
      }),
    ).rejects.toMatchObject({
      name: "ProtocolHttpError",
      message: "Unexpected HTTP status 503 for POST /games/:gameId",
      status: 503,
    });

    const malformed = createRestClient(contract, {
      baseUrl: "https://service.test",
      fetch: async () => Response.json({ success: true, amount: "seven" }),
    });
    await expect(
      malformed.update({
        params: { gameId: "game" },
        query: { fresh: false },
        body: { amount: 1 },
      }),
    ).rejects.toBeInstanceOf(ProtocolResponseError);
    await expect(
      malformed.update({
        params: { gameId: "game" },
        query: { fresh: false },
        body: { amount: 1 },
      }),
    ).rejects.toMatchObject({
      name: "ProtocolResponseError",
      message: "Invalid HTTP 200 response for POST /games/:gameId",
      cause: expect.any(z.ZodError),
    });
  });

  test("rejects response bodies that are not JSON", async () => {
    const client = createRestClient(contract, {
      baseUrl: "https://service.test",
      fetch: async () => new Response("<html>bad gateway</html>"),
    });
    const failure = client.update({
      params: { gameId: "game" },
      query: { fresh: false },
      body: { amount: 1 },
    });
    await expect(failure).rejects.toBeInstanceOf(ProtocolResponseError);
    await expect(failure).rejects.toThrow(
      "Invalid JSON response for POST /games/:gameId",
    );
    await expect(failure).rejects.toMatchObject({
      cause: expect.any(SyntaxError),
    });
  });

  test("refuses to build URLs from missing path or non-primitive query values", async () => {
    let called = false;
    const fetch = async () => {
      called = true;
      return Response.json({ success: true, amount: 1 });
    };
    const loose = {
      missing: defineEndpoint({
        method: "GET",
        authenticated: false,
        path: "/games/:gameId",
        responses: { 200: z.unknown() },
      }),
      unresolved: defineEndpoint({
        method: "GET",
        authenticated: false,
        path: "/games/::gameId",
        params: z.strictObject({ gameId: z.string() }),
        responses: { 200: z.unknown() },
      }),
      nested: defineEndpoint({
        method: "GET",
        authenticated: false,
        path: "/games",
        query: z.strictObject({ ids: z.array(z.unknown()) }),
        responses: { 200: z.unknown() },
      }),
    } as const;
    const client = createRestClient(loose, {
      baseUrl: "https://service.test",
      fetch,
    });

    await expect(client.missing()).rejects.toThrow(
      "Missing path parameter: gameId",
    );
    await expect(
      client.unresolved({ params: { gameId: "game" } }),
    ).rejects.toThrow("Unresolved path parameters in /games/:game");
    await expect(
      client.nested({ query: { ids: ["one", { id: "two" }] } }),
    ).rejects.toThrow("Query parameter ids must be a primitive value");
    expect(called).toBe(false);
  });

  test("leaves the status error plain when the body has no error message", () => {
    for (const data of [
      null,
      "plain text",
      7,
      { message: "not the error field" },
      { error: 7 },
    ]) {
      const result: { status: number; data: unknown; response: Response } = {
        status: 502,
        data,
        response: new Response(null, { status: 502 }),
      };
      expect(() => expectStatus(result, 200)).toThrow(
        /^Expected HTTP 200, received 502$/,
      );
    }
  });
});

describe("oracle contracts", () => {
  test("validates versioned token policies", () => {
    const policy = TokenPolicySchema.parse({
      mint: ADDRESS,
      enabled: true,
      minimumAmountRaw: "1000000",
      acceptedMinimumAmountRaw: "950000",
      revision: 7,
      effectiveAt: "2026-09-02T12:00:00.000Z",
    });

    expect(policy.revision).toBe(7);
    expect(String(policy.minimumAmountRaw)).toBe("1000000");
    expect(String(policy.acceptedMinimumAmountRaw)).toBe("950000");
    expect(
      TokenPoliciesResponseSchema.parse({
        ...SERVICE,
        success: true,
        policies: [policy],
      }).policies,
    ).toHaveLength(1);

    expect(() =>
      TokenPolicySchema.parse({
        mint: ADDRESS,
        enabled: true,
        minimumAmountRaw: "18446744073709551616",
        acceptedMinimumAmountRaw: "950000",
        revision: 7,
        effectiveAt: "2026-09-02T12:00:00.000Z",
      }),
    ).toThrow();
    expect(() =>
      TokenPolicySchema.parse({
        mint: ADDRESS,
        enabled: true,
        minimumAmountRaw: "1",
        acceptedMinimumAmountRaw: "1",
        revision: -1,
        effectiveAt: "not-a-timestamp",
      }),
    ).toThrow();
    expect(() =>
      TokenPolicySchema.parse({
        mint: ADDRESS,
        enabled: true,
        minimumAmountRaw: "1000000",
        acceptedMinimumAmountRaw: "1000001",
        revision: 7,
        effectiveAt: "2026-09-02T12:00:00.000Z",
      }),
    ).toThrow("accepted minimum must not exceed");
  });

  test("validates every creation-policy rejection code", () => {
    for (const code of [
      "unsupported_mint",
      "token_disabled",
      "amount_below_minimum",
      "policy_unavailable",
    ] as const) {
      expect(
        CreationPolicyRejectionSchema.parse({
          ...SERVICE,
          success: false,
          error: "Creation policy rejected the transaction",
          code,
          mint: ADDRESS,
          minimumAmountRaw: "1000000",
          acceptedMinimumAmountRaw: "950000",
          revision: 7,
        }).code,
      ).toBe(code);
    }

    expect(() =>
      CreationPolicyRejectionSchema.parse({
        ...SERVICE,
        success: false,
        error: "Creation policy rejected the transaction",
        code: "unknown_policy_error",
      }),
    ).toThrow();
  });

  test("normalizes supported and future game type labels", () => {
    expect(
      GenerateHashRequestSchema.parse({ gameType: "  Giveaway  " }).gameType,
    ).toBe("giveaway");
    expect(
      GenerateHashRequestSchema.parse({ gameType: "future-game" }).gameType,
    ).toBe("future-game");
    expect(() =>
      GenerateHashRequestSchema.parse({ gameType: "x".repeat(129) }),
    ).toThrow();
  });

  test("parses a generated commitment response", () => {
    const result = GenerateHashResponseSchema.parse({
      ...SERVICE,
      success: true,
      randomHash: "ab".repeat(32),
      gameAddress: ADDRESS,
      oracleOperator: OTHER_ADDRESS,
    });

    expect(String(result.oracleOperator)).toBe(OTHER_ADDRESS);
  });

  test("rejects extra signing request fields", () => {
    expect(() =>
      SignGameTransactionRequestSchema.parse({
        txBase64: "AQIDBA==",
        secret: "leak",
      }),
    ).toThrow();
  });
});

describe("indexer contracts", () => {
  test("preserves operator game closure audit fields in backfill pages", () => {
    const page = HistoricalGameEventPageSchema.parse({
      initialized: [],
      completed: [],
      closed: [],
      operatorClosed: [
        {
          signature: NONZERO_SIGNATURE,
          gameKey: ADDRESS,
          creator: OTHER_ADDRESS,
          operator: ADDRESS,
          refundedAmount: "9007199254740993",
          recoveredLamports: 2,
          timestamp: 3,
          slot: 4,
        },
      ],
      membership: [],
      nextBefore: null,
      oldestSlot: 4,
      transactions: 1,
      complete: true,
    });

    expect(page.operatorClosed[0]?.recoveredLamports).toBe(2);
    expect(String(page.operatorClosed[0]?.refundedAmount)).toBe(
      "9007199254740993",
    );
    expect(() =>
      HistoricalGameEventPageSchema.parse({
        ...page,
        operatorClosed: [
          { ...page.operatorClosed[0]!, refundedAmount: 9_007_199_254_740_992 },
        ],
      }),
    ).toThrow();
  });

  test("protects state-changing indexing and declares implementation statuses", () => {
    expect(indexerContract.triggerIndex.authenticated).toBe(true);
    expect(indexerContract.triggerIndex.responses[401]).toBe(
      SimpleApiErrorSchema,
    );
    expect(indexerContract.latestGames.responses[400]).toBe(
      SimpleApiErrorSchema,
    );
    expect(indexerContract.gameByKey.responses[500]).toBe(SimpleApiErrorSchema);
    expect(indexerContract.playerActiveGames.responses[500]).toBe(
      SimpleApiErrorSchema,
    );
    expect(indexerContract.commitBackfill.responses[500]).toBe(
      SimpleApiErrorSchema,
    );
  });

  test("parses current game and stats responses", () => {
    expect(
      IndexerGamesResponseSchema.parse({
        games: [
          {
            signature: SIGNATURE,
            gameKey: ADDRESS,
            winner: OTHER_ADDRESS,
            winnerAmount: 20,
            feeAmount: 1,
            ticketsCount: 2,
            tokenMint: OTHER_ADDRESS,
            timestamp: 1,
            slot: 2,
          },
        ],
        total: 1,
        page: 1,
        limit: 50,
      }).total,
    ).toBe(1);

    expect(
      IndexerStatsResponseSchema.parse({
        totalGames: 0,
        uniquePlayers: 0,
        financials: [],
        lastUpdated: 0,
      }).financials,
    ).toEqual([]);
  });

  test("normalizes and bounds route queries", () => {
    expect(LatestGamesQuerySchema.parse({ limit: "10" }).limit).toBe(10);
    expect(LatestGamesQuerySchema.parse({ limit: "100" }).limit).toBe(100);
    expect(() => LatestGamesQuerySchema.parse({ limit: "101" })).toThrow();
    expect(
      String(GameByKeyQuerySchema.parse({ gameKey: ADDRESS }).gameKey),
    ).toBe(ADDRESS);
  });
});

describe("web contracts", () => {
  test("declares sanitized client and dependency failures", () => {
    expect(webContract.verifyGame.responses[403]).toBe(SimpleApiErrorSchema);
    expect(webContract.game.responses[503]).toBe(SimpleApiErrorSchema);
    expect(webContract.verifyGame.responses[503]).toBe(SimpleApiErrorSchema);
    expect(webContract.cachedVerifyGame.responses[503]).toBe(
      SimpleApiErrorSchema,
    );
  });

  test("accepts positive u64 amounts and rejects zero", () => {
    const request = {
      creator: ADDRESS,
      tokenMint: OTHER_ADDRESS,
      type: "coinflip" as const,
      minPlayers: 2,
      maxPlayers: 2,
      timeoutSeconds: 60,
    };

    expect(
      String(CreateGameRequestSchema.parse({ ...request, amount: "1" }).amount),
    ).toBe("1");
    expect(() =>
      CreateGameRequestSchema.parse({ ...request, amount: "0" }),
    ).toThrow("Amount must be positive");
  });

  test("enforces game-specific player limits", () => {
    expect(() =>
      CreateGameRequestSchema.parse({
        creator: ADDRESS,
        tokenMint: OTHER_ADDRESS,
        type: "coinflip",
        amount: "1",
        minPlayers: 1,
        maxPlayers: 2,
        timeoutSeconds: 60,
      }),
    ).toThrow();
    const giveaway = {
      creator: ADDRESS,
      tokenMint: OTHER_ADDRESS,
      type: "giveaway" as const,
      amount: "1",
      minPlayers: 1,
      maxPlayers: 1,
      timeoutSeconds: 60,
    };
    expect(CreateGameRequestSchema.parse(giveaway).minPlayers).toBe(1);
    const inverted = CreateGameRequestSchema.safeParse({
      ...giveaway,
      minPlayers: 3,
      maxPlayers: 2,
    });
    expect(inverted.success).toBe(false);
    expect(inverted.error?.issues).toMatchObject([
      {
        code: "custom",
        path: ["maxPlayers"],
        message: "Maximum players must not be lower than minimum players",
      },
    ]);
    const lonely = CreateGameRequestSchema.safeParse({
      ...giveaway,
      type: "coinflip",
    });
    expect(lonely.error?.issues).toMatchObject([
      {
        code: "custom",
        path: ["minPlayers"],
        message: "Minimum players for coinflip is 2",
      },
    ]);
  });

  test("parses a prepared transaction response", () => {
    expect(
      String(
        PrepareGameResponseSchema.parse({
          txBase64: "AQIDBA==",
          gameAddress: ADDRESS,
          lastValidBlockHeight: 1,
        }).gameAddress,
      ),
    ).toBe(ADDRESS);
  });

  test("validates dynamic route parameters", () => {
    expect(
      String(GameAddressParamsSchema.parse({ address: ADDRESS }).address),
    ).toBe(ADDRESS);
    expect(
      String(VerifyGameParamsSchema.parse({ signature: SIGNATURE }).signature),
    ).toBe(SIGNATURE);
  });
});
