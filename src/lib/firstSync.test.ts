import { describe, expect, it } from "vitest";

import {
  clearFirstSyncPending,
  firstSyncPendingKey,
  isFirstSyncPending,
  markFirstSyncPending,
  readPendingFirstSync,
} from "./firstSync";

const memoryStorage = () => {
  const values = new Map<string, string>();

  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
};

const blockedStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

describe("first-sync pending flag", () => {
  it("marks and reads the waiting account", () => {
    const storage = memoryStorage();

    expect(readPendingFirstSync(storage)).toBeNull();
    expect(markFirstSyncPending(storage, "account-a")).toBe(true);
    expect(storage.values.get(firstSyncPendingKey)).toBe("account-a");
    expect(readPendingFirstSync(storage)).toBe("account-a");
    expect(isFirstSyncPending(storage, "account-a")).toBe(true);
    expect(isFirstSyncPending(storage, "account-b")).toBe(false);
  });

  it("only reports a change when a new account becomes pending", () => {
    const storage = memoryStorage();

    expect(markFirstSyncPending(storage, "account-a")).toBe(true);
    expect(markFirstSyncPending(storage, "account-a")).toBe(false);
    expect(markFirstSyncPending(storage, "account-b")).toBe(true);
    expect(readPendingFirstSync(storage)).toBe("account-b");
  });

  it("ignores an empty account id", () => {
    const storage = memoryStorage();

    expect(markFirstSyncPending(storage, "")).toBe(false);
    expect(storage.values.size).toBe(0);
    expect(isFirstSyncPending(storage, "")).toBe(false);
  });

  it("clears only the matching account's wait", () => {
    const storage = memoryStorage();

    markFirstSyncPending(storage, "account-a");

    expect(clearFirstSyncPending(storage, "account-b")).toBe(false);
    expect(readPendingFirstSync(storage)).toBe("account-a");
    expect(clearFirstSyncPending(storage, "account-a")).toBe(true);
    expect(readPendingFirstSync(storage)).toBeNull();
    expect(clearFirstSyncPending(storage, "account-a")).toBe(false);
  });

  it("treats missing or blocked storage as no pending wait", () => {
    expect(readPendingFirstSync(undefined)).toBeNull();
    expect(isFirstSyncPending(undefined, "account-a")).toBe(false);
    expect(markFirstSyncPending(undefined, "account-a")).toBe(false);
    expect(clearFirstSyncPending(undefined, "account-a")).toBe(false);

    expect(readPendingFirstSync(blockedStorage)).toBeNull();
    expect(isFirstSyncPending(blockedStorage, "account-a")).toBe(false);
    expect(markFirstSyncPending(blockedStorage, "account-a")).toBe(false);
    expect(clearFirstSyncPending(blockedStorage, "account-a")).toBe(false);
  });
});
