import { describe, expect, it } from "vitest";
import { resolvePort } from "../../server/index";

describe("the HTTP listener port", () => {
  it("uses the documented default when PORT is unset", () => {
    expect(resolvePort(undefined)).toBe(3000);
  });

  it.each([
    ["1", 1],
    ["4173", 4173],
    ["65535", 65535],
  ])("accepts decimal port %s", (value, expected) => {
    expect(resolvePort(value)).toBe(expected);
  });

  it.each(["", "0", "65536", "4173.5", " 4173", "0x104d", "4e3", "abc"])(
    "rejects invalid PORT %j instead of silently selecting another port",
    (value) => {
      expect(() => resolvePort(value)).toThrow(
        "PORT must be an integer between 1 and 65535.",
      );
    },
  );
});
