import { describe, expect, it } from "vitest";
import { decodeTextPreview, looksLikeText } from "./textPreview";

const enc = (s: string) => new TextEncoder().encode(s);

describe("text previews", () => {
  it("decodes UTF-8 text", () => {
    expect(decodeTextPreview(enc("Sång\nvers 2\n"), false)).toBe("Sång\nvers 2\n");
  });

  it("rejects binary data", () => {
    expect(decodeTextPreview(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1]), false)).toBeNull();
    expect(decodeTextPreview(new Uint8Array([0xff, 0xfe, 0xfd]), false)).toBeNull();
    expect(
      decodeTextPreview(new Uint8Array(Array.from({ length: 20 }, () => 7)), false),
    ).toBeNull();
  });

  it("drops a character cut in half by truncation", () => {
    const bytes = enc("abå"); // å is two bytes
    expect(decodeTextPreview(bytes.subarray(0, 3), true)).toBe("ab");
    expect(decodeTextPreview(bytes.subarray(0, 3), false)).toBeNull();
  });
});

describe("guessing whether a file is text", () => {
  const guess = (name: string, mime = "", size = 10) => looksLikeText({ name, mime, size });
  it("goes by type, then by name", () => {
    expect(guess("a", "text/plain")).toBe(true);
    expect(guess("a.bin", "application/json")).toBe(true);
    expect(guess("flake.nix", "application/octet-stream")).toBe(true);
    expect(guess("LICENSE")).toBe(true);
    expect(guess("song.flp")).toBe(false);
    expect(guess("scan.pdf", "application/pdf")).toBe(false);
    expect(guess("empty.txt", "text/plain", 0)).toBe(false);
  });
});
