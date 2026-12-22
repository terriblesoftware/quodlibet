// Deciding whether the start of a file is text worth previewing.

/**
 * Decodes `bytes` (the first bytes of a file) as UTF-8 text, or returns null if they look
 * binary. When the file continues past `bytes`, a multi-byte character may be cut in half at
 * the end; up to three trailing bytes are dropped to find a clean boundary.
 */
export function decodeTextPreview(bytes: Uint8Array, truncated: boolean): string | null {
  if (bytes.includes(0)) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const attempts = truncated ? 4 : 1;
  for (let cut = 0; cut < attempts && cut <= bytes.length; cut++) {
    try {
      const text = decoder.decode(bytes.subarray(0, bytes.length - cut));
      // Mostly control characters (other than whitespace) means it's not prose or code.
      const controls = [...text.slice(0, 4096)].filter(
        (c) => c < " " && !"\n\r\t\f".includes(c),
      ).length;
      return controls > 8 ? null : text;
    } catch {
      // Try one byte shorter.
    }
  }
  return null;
}

const TEXT_TYPES = /^text\/|[/+](json|xml|yaml|toml|javascript|typescript|x-sh|sql|x-tex)$/;
const TEXT_NAMES =
  /(^|\/)[^.]+$|\.(txt|md|csv|tsv|log|json|xml|ya?ml|toml|ini|conf|cfg|env|nix|rs|[cm]?[jt]sx?|py|rb|go|java|kt|swift|cs|lua|zig|hs|ex|scala|php|pl|r|jl|[ch](pp|c|h)?|sh|bash|zsh|fish|nu|sql|html?|css|scss|svelte|vue|tex|typ|bib|rst|org|adoc|srt|vtt|abc|ly|scd|glsl|wgsl|diff|patch|lock)$/i;

/** A guess, before having read any of the file (`decodeTextPreview` has the last word). */
export function looksLikeText(file: { name: string; mime: string; size: number }): boolean {
  if (file.size === 0) return false;
  const known = file.mime !== "" && file.mime !== "application/octet-stream";
  return (known && TEXT_TYPES.test(file.mime)) || TEXT_NAMES.test(file.name);
}
