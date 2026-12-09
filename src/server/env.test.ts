import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import config from "../../cloudflare.config";

/**
 * The Worker configuration is the contract every other task builds on, and
 * most of it is only exercised by a real deploy. These tests pin the parts a
 * local run cannot prove: that every binding the rebuild needs is declared,
 * that previews stay trigger-free, and that Oscar has a secret list to fill in.
 */

type ConfigContext = { readonly isPreview: boolean; readonly mode: string | undefined };

const resolve = (context: ConfigContext) => config(context);

const envOf = (context: ConfigContext) => resolve(context).worker.env;

const bindingNames = (context: ConfigContext) => Object.keys(envOf(context));

/** The names declared with `bindings.secret()`, which Oscar must set. */
const secretNames = (context: ConfigContext) =>
  Object.entries(envOf(context))
    .filter(([, binding]) => binding.type === "secret")
    .map(([name]) => name);

const production = { isPreview: false, mode: "production" } as const;
const development = { isPreview: false, mode: "development" } as const;

describe("worker bindings", () => {
  it("declares every resource from the architecture", () => {
    expect(bindingNames(production)).toEqual(
      expect.arrayContaining([
        "DB",
        "USER_STORE",
        "JOB_HUB",
        "UPSTREAM_LIMITER",
        "HISTORY_IMPORT",
        "TRANSFER",
        "BACKUP",
        "MERGE",
        "LEGACY_MIGRATION",
        "MIGRATE_USER",
        "FILES",
        "FLAGS",
        "SPOTISTATS_QUEUE",
        "SPOTIFY_CLIENT_ID",
        "MAINTENANCE_MODE",
        "PUBLIC_ORIGIN",
      ]),
    );
  });

  it("keeps the sync queue's name", () => {
    const queue = envOf(production).SPOTISTATS_QUEUE;

    expect(queue).toMatchObject({ type: "queue", name: "spotistats" });
  });

  it("declares every secret the services need", () => {
    expect(secretNames(production)).toEqual(
      expect.arrayContaining([
        "TOKEN_ENCRYPTION_KEY",
        "ADMIN_TOKEN",
        "SPOTIFY_CLIENT_SECRET",
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "LASTFM_API_KEY",
        "LASTFM_SHARED_SECRET",
        "SOUNDCLOUD_CLIENT_ID",
        "SOUNDCLOUD_CLIENT_SECRET",
        "APPLE_TEAM_ID",
        "APPLE_KEY_ID",
        "APPLE_PRIVATE_KEY",
        "APPLE_CLIENT_ID",
        "APPLE_CLIENT_SECRET",
      ]),
    );
  });
});

describe("flags override", () => {
  it("is only declared in development", () => {
    expect(bindingNames(development)).toContain("FLAGS_OVERRIDE");
    expect(bindingNames(production)).not.toContain("FLAGS_OVERRIDE");
  });

  it("stays out of a preview built in development mode", () => {
    // A preview deploy without `--mode production` is evaluated as
    // development, but it still shares the production D1 database, so the
    // local override and the dev sign-in secret must not be bound there.
    const names = bindingNames({ isPreview: true, mode: "development" });

    expect(names).not.toContain("FLAGS_OVERRIDE");
    expect(names).not.toContain("DEV_SESSION");
  });
});

const schedules = (context: ConfigContext) =>
  resolve(context)
    .worker.triggers.filter((trigger) => trigger.type === "scheduled")
    .map((trigger) => trigger.schedule);

describe("triggers", () => {
  it("runs the sync and the daily housekeeping cron in production", () => {
    expect(schedules(production)).toEqual(["*/15 * * * *", "17 3 * * *"]);
  });

  it("keeps previews trigger-free", () => {
    expect(resolve({ isPreview: true, mode: "production" }).worker.triggers).toEqual([]);
  });
});

describe(".dev.vars.example", () => {
  it("lists every secret with an empty value", () => {
    const example = readFileSync(
      new URL("../../.dev.vars.example", import.meta.url),
      "utf8",
    );
    const listed = example
      .split("\n")
      .filter((line) => /^[A-Z0-9_]+=/.test(line))
      .map((line) => line.slice(0, line.indexOf("=")));

    // DEV_SESSION is a development-only var, not a secret production needs:
    // it gates the QA sign-in route and is documented beside the secrets.
    expect(listed.sort()).toEqual(
      [...secretNames(production), "DEV_SESSION"].sort(),
    );
  });
});