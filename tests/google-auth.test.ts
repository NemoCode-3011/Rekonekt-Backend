import assert from "node:assert/strict";
import { test } from "node:test";
import { pool } from "../src/database/db";
import googleClient from "../src/config/google";
import { redisClient } from "../src/config/redis";
import {
  createGoogleUserQuery,
  getUserByEmailForGoogleQuery,
  getUserByGoogleIdQuery,
} from "../src/model/auth.queries";
import { authenticateWithGoogle } from "../src/service/googleAuth.service";

test("first verified Google sign-in creates a visitor account", async (t) => {
  const originalQuery = pool.query;
  const originalClientId = process.env.GOOGLE_CLIENT_ID;
  const createdUsers: unknown[][] = [];
  let createdSession: { key: string; value: string } | undefined;
  process.env.GOOGLE_CLIENT_ID = "test-google-client";

  pool.query = (async (query: string, values?: unknown[]) => {
    if (query === getUserByGoogleIdQuery || query === getUserByEmailForGoogleQuery) {
      return { rows: [] };
    }
    if (query === createGoogleUserQuery) {
      createdUsers.push(values ?? []);
      return {
        rows: [
          {
            id: 17,
            name: values?.[0],
            email: values?.[1],
            role: "visitor",
            preferred_language: "en",
            is_verified: true,
          },
        ],
      };
    }
    throw new Error(`Unexpected query: ${query}`);
  }) as typeof pool.query;

  t.mock.method(
    googleClient,
    "verifyIdToken",
    async () =>
      ({
        getPayload: () => ({
          sub: "google-account-17",
          email: "New.User@Example.com",
          email_verified: true,
          name: "New User",
        }),
      }) as Awaited<ReturnType<typeof googleClient.verifyIdToken>>,
  );
  t.mock.method(
    redisClient,
    "set",
    async (key: string, value: string) => {
      createdSession = { key, value };
      return "OK";
    },
  );
  t.after(() => {
    pool.query = originalQuery;
    if (originalClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = originalClientId;
  });

  const result = await authenticateWithGoogle("test-google-credential");

  assert.equal(result.user.email, "new.user@example.com");
  assert.equal(result.user.role, "visitor");
  assert.equal(result.user.is_verified, true);
  assert.equal(createdUsers.length, 1);
  assert.equal(createdUsers[0][1], "new.user@example.com");
  assert.equal(createdUsers[0][3], "google-account-17");
  assert.ok(createdSession?.key.startsWith("session:"));
  assert.deepEqual(JSON.parse(createdSession!.value), { userId: 17 });
});
