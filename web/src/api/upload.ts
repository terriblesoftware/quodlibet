// Uploads via XMLHttpRequest, because fetch() still cannot report upload progress.
import { ApiError, reportStatus, toErrorBody } from "./client";
import type { Blob as BlobInfo, ImportReport, VaultId } from "./types";

export type UploadProgress = { loaded: number; total: number };

type UploadOptions = { signal?: AbortSignal; onProgress?: (p: UploadProgress) => void };

export const uploadBlob = (
  vault: VaultId,
  body: globalThis.Blob,
  mime: string,
  opts?: UploadOptions,
): Promise<BlobInfo> => upload(`/api/v1/vaults/${vault}/blobs`, body, mime, opts);

/** Adds the ideas of an exported ZIP. After the upload, the server needs a while to read it. */
export const importArchive = (
  vault: VaultId,
  archive: globalThis.Blob,
  opts?: UploadOptions,
): Promise<ImportReport> =>
  upload(`/api/v1/vaults/${vault}/import`, archive, "application/zip", opts);

function upload<T>(
  url: string,
  body: globalThis.Blob,
  mime: string,
  opts: UploadOptions = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", mime || "application/octet-stream");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.({ loaded: e.loaded, total: e.total });
    };
    xhr.onload = () => {
      reportStatus(xhr.status);
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as T);
      else reject(new ApiError(xhr.status, toErrorBody(xhr.response, xhr.status)));
    };
    xhr.onerror = () => reject(new Error("network error during upload"));
    xhr.onabort = () => reject(new DOMException("upload aborted", "AbortError"));
    opts.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

export function blobUrl(vault: VaultId, hash: string): string {
  return `/api/v1/vaults/${vault}/blobs/${hash}`;
}
