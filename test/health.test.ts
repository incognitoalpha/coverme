import { describe, expect, it } from "vitest";
import { health } from "../src/health.js";

describe("health", () => {
  it("reports the service as ok", () => {
    expect(health()).toEqual({ status: "ok", service: "coverme" });
  });
});
