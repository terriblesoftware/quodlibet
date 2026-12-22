import { describe, expect, it } from "vitest";
import { displayKeys } from "./keys";

describe("key names in the help", () => {
  it("are readable", () => {
    expect(displayKeys(["g", "g"])).toBe("gg");
    expect(displayKeys(["C-d"])).toBe("Ctrl-d");
    expect(displayKeys(["Space", "t"])).toBe("Space t");
    expect(displayKeys(["ArrowLeft"])).toBe("←");
  });
});
