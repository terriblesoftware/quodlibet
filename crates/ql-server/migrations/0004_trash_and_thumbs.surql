-- Deleted ideas stay in the trash for a while before they are purged.
DEFINE FIELD deleted_at ON idea TYPE option<datetime>;

-- Images can carry a small version for the board.
DEFINE FIELD OVERWRITE content ON block TYPE
      { kind: "text", markdown: string }
    | { kind: "image", blob: string, width: int, height: int, thumb: option<string> }
    | { kind: "audio", blob: string, duration_ms: int, peaks: option<string> }
    | { kind: "video", blob: string, duration_ms: int, width: int, height: int, poster: option<string> }
    | { kind: "file", blob: string, name: string, mime: string, size: int };
DEFINE FIELD OVERWRITE blobs ON block TYPE array<string>
    VALUE array::filter([content.blob, content.thumb, content.peaks, content.poster], |$v| type::is_string($v));
