import { Readable } from "node:stream";
import { publicUrl, saveImage } from "./store.js";

type Image = { buffer: Buffer; contentType: string };

export async function hostedUrls(images: Image[]) {
  return Promise.all(images.map(async ({ buffer, contentType }) => {
    const { id, ext } = await saveImage(buffer, contentType);
    return publicUrl(id, ext);
  }));
}

// Base64 has no JSON escapes. Split on multiples of 3 so padding occurs only
// at the end of each image, and let the socket apply backpressure.
function* base64Chunks(images: Image[], prompt: string, created: number) {
  const step = 48 * 1024;
  const suffix = `","revised_prompt":${JSON.stringify(prompt)}}`;
  yield `{"created":${created},"data":[`;
  for (const [i, { buffer }] of images.entries()) {
    yield (i ? "," : "") + '{"b64_json":"';
    for (let offset = 0; offset < buffer.length; offset += step) {
      yield buffer.toString("base64", offset, offset + step);
    }
    yield suffix;
  }
  yield "]}";
}

export async function imageResponse(images: Image[], prompt: string, format: string) {
  const created = Math.floor(Date.now() / 1000);
  if (format === "b64_json") {
    return Readable.from(base64Chunks(images, prompt, created), { objectMode: false });
  }
  const urls = await hostedUrls(images);
  return { created, data: urls.map((url) => ({ url, revised_prompt: prompt })) };
}
