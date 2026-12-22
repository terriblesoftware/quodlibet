-- Blocks can hold any file (kept as opaque bytes, offered for download).
DEFINE FIELD OVERWRITE content ON block TYPE
      { kind: "text", markdown: string }
    | { kind: "image", blob: string, width: int, height: int }
    | { kind: "audio", blob: string, duration_ms: int, peaks: option<string> }
    | { kind: "video", blob: string, duration_ms: int, width: int, height: int, poster: option<string> }
    | { kind: "file", blob: string, name: string, mime: string, size: int };
DEFINE FIELD OVERWRITE blobs ON block TYPE array<string>
    VALUE array::filter([content.blob, content.peaks, content.poster], |$v| type::is_string($v));
