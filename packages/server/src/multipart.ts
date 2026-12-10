import { randomBytes } from "node:crypto";

export interface MultipartFile {
  field: string;
  filename: string;
  content: Buffer;
}

/** Builds a multipart/form-data body (used by tests and the seed script). */
export function buildMultipart(fields: Record<string, string>, files: MultipartFile[]) {
  const boundary = `----tracepulse${randomBytes(8).toString("hex")}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
    chunks.push(file.content);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}
