import sharp from "sharp";

const MAX_INPUT = 20 * 1024 * 1024;
const MAX_CACHE = 16 * 1024 * 1024;
const failure = (message, status) => Object.assign(Error(message), { status });

// Only derived pixels are cached in process memory, scoped to actor/workspace.
// Every hit still requires a fresh native attachment authorization by the caller.
export class AttachmentThumbnails {
  constructor() {
    this.cache = new Map();
    this.bytes = 0;
    this.active = 0;
  }
  async read({ user, workspace, id, metadata, download, signal }) {
    if (metadata.id !== id) throw failure("附件身份核对失败", 502);
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(metadata.content_type || ""))
      throw failure("此图片格式请点击查看原图", 415);
    if (
      !Number.isSafeInteger(metadata.size_bytes) ||
      metadata.size_bytes > MAX_INPUT ||
      metadata.size_bytes < 0
    )
      throw failure("图片过大，请点击查看原图", 413);
    const key = JSON.stringify([
      user,
      workspace,
      id,
      metadata.size_bytes,
      metadata.content_type,
    ]);
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60_000) {
      signal?.throwIfAborted();
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.data;
    }
    if (cached) {
      this.bytes -= cached.data.length;
      this.cache.delete(key);
    }
    if (this.active >= 2) throw failure("缩略图繁忙，请稍后重试", 429);
    this.active++;
    try {
      const response = await download();
      if (!response.ok) throw failure("附件不存在或无权访问", response.status);
      if (Number(response.headers.get("content-length")) > MAX_INPUT)
        throw failure("图片过大", 413);
      if (!response.body) throw failure("图片内容为空", 415);
      const reader = response.body.getReader(),
        chunks = [];
      let size = 0;
      try {
        for (;;) {
          signal?.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_INPUT) throw failure("图片过大", 413);
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      signal?.throwIfAborted();
      const input = Buffer.concat(chunks);
      const raster =
        input
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
        (input[0] === 255 && input[1] === 216 && input[2] === 255) ||
        /^GIF8[79]a$/.test(input.subarray(0, 6).toString("ascii")) ||
        (input.subarray(0, 4).toString() === "RIFF" &&
          input.subarray(8, 12).toString() === "WEBP") ||
        (input.subarray(4, 8).toString() === "ftyp" &&
          /avif|avis/.test(input.subarray(8, 32).toString("ascii")));
      if (!raster) throw failure("此图片格式请点击查看原图", 415);
      const data = await sharp(input, {
        limitInputPixels: 32_000_000,
        animated: false,
        sequentialRead: true,
      })
        .rotate()
        .resize({
          width: 480,
          height: 360,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 70 })
        .timeout({ seconds: 3 })
        .toBuffer();
      signal?.throwIfAborted();
      this.cache.set(key, { at: Date.now(), data });
      this.bytes += data.length;
      while (this.cache.size > 128 || this.bytes > MAX_CACHE) {
        const oldest = this.cache.keys().next().value;
        this.bytes -= this.cache.get(oldest).data.length;
        this.cache.delete(oldest);
      }
      return data;
    } catch (error) {
      if (error.status || signal?.aborted) throw error;
      throw failure("无法生成缩略图，请点击查看原图", 415);
    } finally {
      this.active--;
    }
  }
}
