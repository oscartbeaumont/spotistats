import { describe, expect, it } from "vitest";

import {
  isAssetRequest,
  isMaintenanceOn,
  maintenanceAllows,
  maintenanceApiResponse,
  maintenancePageResponse,
  maintenanceRetryAfterSeconds,
  parseMaintenanceMode,
} from "./maintenance";

describe("parseMaintenanceMode", () => {
  it("treats an unset or blank var as off", () => {
    for (const value of [undefined, "", "   ", "off", " OFF "]) {
      expect(parseMaintenanceMode(value), String(value)).toEqual({
        active: false,
        allowedIps: new Set(),
      });
    }
  });

  it("holds the site on `on`", () => {
    const mode = parseMaintenanceMode("on");
    expect(mode.active).toBe(true);
    expect(maintenanceAllows(mode, "203.0.113.7")).toBe(false);
    expect(maintenanceAllows(mode, null)).toBe(false);
  });

  it("lets an allow list through while holding everyone else", () => {
    const mode = parseMaintenanceMode("allow: 203.0.113.7 , 2001:db8::1 ");
    expect(mode.active).toBe(true);
    expect(maintenanceAllows(mode, "203.0.113.7")).toBe(true);
    expect(maintenanceAllows(mode, "2001:db8::1")).toBe(true);
    expect(maintenanceAllows(mode, "203.0.113.8")).toBe(false);
    expect(maintenanceAllows(mode, null)).toBe(false);
    expect(maintenanceAllows(mode, "")).toBe(false);
  });

  it("holds the site when `allow:` names nobody", () => {
    const mode = parseMaintenanceMode("allow:");
    expect(mode.active).toBe(true);
    expect(maintenanceAllows(mode, "203.0.113.7")).toBe(false);
  });

  it("leaves the site up for a value it does not understand", () => {
    for (const value of ["onn", "true", "maintenance", "allow"]) {
      expect(parseMaintenanceMode(value).active, value).toBe(false);
    }
  });

  it("reads the switch for the cron and queue handlers", () => {
    expect(isMaintenanceOn(undefined)).toBe(false);
    expect(isMaintenanceOn("on")).toBe(true);
    expect(isMaintenanceOn("allow:203.0.113.7")).toBe(true);
    expect(isMaintenanceOn("off")).toBe(false);
  });
});

describe("isAssetRequest", () => {
  it("passes the platform-served files through", () => {
    for (const path of [
      "/assets/index-abc123.js",
      "/favicon.ico",
      "/robots.txt",
      "/sitemap.xml",
      "/llms.txt",
      "/llms-full.txt",
      "/manifest.webmanifest",
      "/ROBOTS.TXT",
    ]) {
      expect(isAssetRequest(path), path).toBe(true);
    }
  });

  it("does not treat a page or an API route as an asset", () => {
    for (const path of ["/", "/account", "/api/account/profile", "/assets"]) {
      expect(isAssetRequest(path), path).toBe(false);
    }
  });
});

describe("maintenance responses", () => {
  it("serves a self-contained page with no app JavaScript", async () => {
    const response = maintenancePageResponse();
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe(
      String(maintenanceRetryAfterSeconds),
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");

    const body = await response.text();
    expect(body).toContain("<!doctype html>");
    expect(body).toContain("Spotistats is being rebuilt");
    // A holding page that loads the app would fail on the asset requests it
    // makes while the site is held.
    expect(body).not.toContain("<script");
  });

  it("answers an API caller with a 503 JSON body", async () => {
    const response = maintenanceApiResponse();
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe(
      String(maintenanceRetryAfterSeconds),
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(await response.json()).toEqual({
      error: "maintenance",
      message: expect.stringContaining("maintenance"),
    });
  });
});