import type { FastifyRequest } from "fastify";
import { downloadImage } from "./flow/client.js";
import { filenameFor, sniffImage } from "./image.js";
import { assertPublicUrl } from "./net-guard.js";

export const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_REMOTE_BYTES = 15 * 1024 * 1024;

export async function readEdit(req: FastifyRequest, signal?: AbortSignal) {
  const images: { data: Buffer; mime: string; filename: string }[] = [];
  let remaining = MAX_INPUT_BYTES;
  const fields: Record<string, any> = Object.create(null);
  function checkCount() {
    if (images.length >= 4) throw new Error("too many input images (max 4)");
  }
  function checkSize(bytes: number) {
    if (bytes > remaining) throw new Error("input images exceed 20MB");
  }
  function add(data: Buffer, mime: string, filename?: string) {
    checkSize(data.length);
    remaining -= data.length;
    const sniffed = sniffImage(data, mime);
    images.push({ data, mime: sniffed.mime, filename: filenameFor(filename, sniffed.ext) });
  }

  if (req.isMultipart()) {
    for await (const part of req.parts()) {
      if (part.type === "field") {
        fields[part.fieldname] = String(part.value ?? "");
        continue;
      }
      checkCount();
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of part.file) {
        bytes += chunk.length;
        checkSize(bytes);
        chunks.push(chunk);
      }
      if (part.file.truncated) throw new Error("input images exceed 20MB");
      add(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bytes), part.mimetype, part.filename);
    }
  } else {
    const body = (req.body || {}) as any;
    const { images: input, image_url, ...options } = body;
    Object.assign(fields, options);
    const list = Array.isArray(input) ? input : image_url ? [image_url] : [];
    for (const item of list) {
      signal?.throwIfAborted();
      const url = typeof item === "string" ? item : item?.image_url || item?.url;
      if (!url) continue;
      checkCount();
      if (url.startsWith("data:")) {
        const comma = url.indexOf(";base64,");
        if (comma < 6) continue;
        const encoded = url.slice(comma + 8);
        checkSize(Buffer.byteLength(encoded, "base64"));
        add(Buffer.from(encoded, "base64"), url.slice(5, comma));
      } else {
        await assertPublicUrl(url);
        const dl = await downloadImage(url, Math.min(remaining, MAX_REMOTE_BYTES), signal);
        add(dl.data, dl.contentType);
      }
    }
    // Drop the encoded request before waiting in the generation queue.
    req.body = undefined;
  }
  return { images, fields };
}
