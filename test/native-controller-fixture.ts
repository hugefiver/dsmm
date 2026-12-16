import assert from "node:assert/strict";
import type { Context } from "@deepseek-ai/cordis";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { AttachmentId, AttachmentStore, type ImageAttachmentRef, type SaveImageAttachment } from "@deepseek-ai/dsh-attachment";
import type { GenerateOptions } from "@deepseek-ai/dsh-llm";
import { nativeFixturePlugin } from "./native-routing-fixture.ts";

export const fixturePng = { type: "image", mediaType: "image/png", name: "pixel.png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" } as const;

export async function assertFixtureImage(attachments: AttachmentStore, { messages }: GenerateOptions) {
  const inputs = messages.filter(message => message.role === "user" && message.content.some(part => part.type === "image"));
  assert.equal(inputs.length, 1);
  const images = inputs[0].content.filter(part => part.type === "image");
  assert.equal(images.length, 1);
  const [image] = images;
  assert.ok(!image.offloaded);
  assert.equal(image.attachment.name, fixturePng.name);
  const stored = await attachments.readImage(image.attachment);
  assert.equal(Buffer.from(stored.data).toString("base64"), fixturePng.data);
  return inputs[0];
}

export class FixtureAttachments extends AttachmentStore {
  readonly imageLimits = { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1024, maxImageDimension: 32, mediaTypes: ["image/png" as const] };
  private pixel?: Uint8Array;
  async validateImage(input: SaveImageAttachment) {
    assert.equal(input.mediaType, fixturePng.mediaType);
    assert.equal(Buffer.from(input.data).toString("base64"), fixturePng.data);
  }
  async saveImage({ data, mediaType, name }: SaveImageAttachment) {
    this.pixel = data;
    return { attachmentId: AttachmentId("pixel"), mediaType, bytes: data.length, width: 1, height: 1, ...(name === undefined ? {} : { name }) };
  }
  async readImage(ref: ImageAttachmentRef) {
    assert.equal(ref.attachmentId, "pixel");
    assert.ok(this.pixel);
    return { ref, data: this.pixel };
  }
}

/** Native controller services backed only by fixture-local memory. */
export async function installFixtureController(ctx: Context): Promise<void> {
  const peer = "@deepseek-ai/dsh-api-session-controller";
  const load = (name: string) => nativeFixturePlugin(`@deepseek-ai/${name}`, peer);
  const credentials = await load("dsh-credentials");
  class MemoryCredentials extends credentials.CredentialProvider {
    readonly records = new Map<string, unknown>();
    async modifyRecord(key: string, modify: (current: unknown) => Promise<unknown>) {
      const next = await modify(this.records.get(key));
      if (next !== undefined) this.records.set(key, next);
      return this.records.get(key);
    }
  }
  await ctx.plugin(MemoryCredentials).await();
  await ctx.plugin(FixtureAttachments).await();
  ctx.provide("remoteAccess", { decide() { return { kind: "deny", reason: "policy" }; } });
  for (const name of ["dsh-typert-registry", "dsh-api-gateway", "dsh-client-connection", "dsh-client-file-upload", "dsh-agent-default-model"]) {
    const module = await load(name);
    await ctx.plugin(module.default ?? module, name === "dsh-agent-default-model" ? { provider: "fixture", model: "native-default" } : {}).await();
  }
  const domain = await load("dsh-storage-domain");
  const sdk = createRequire(createRequire(import.meta.url).resolve(peer));
  const storageSdk = createRequire(sdk.resolve("@deepseek-ai/dsh-storage-domain"));
  const storage = await import(pathToFileURL(storageSdk.resolve("@deepseek-ai/dsh-storage")).href);
  await ctx.plugin(storage.default).await();
  ctx.get("storage")!.backend.register("fixture", {
    kv: { async open(descriptor: { tables: readonly string[] }) {
      const tables: Record<string, Record<string, unknown>> = Object.fromEntries(descriptor.tables.map(name => [name, {}]));
      let global: unknown = null;
      return { async loadAll() { return structuredClone({ tables, global }); },
        async putRecord(table: string, key: string, value: unknown) { tables[table][key] = structuredClone(value); },
        async deleteRecord(table: string, key: string) { delete tables[table][key]; },
        async deleteRecords(table: string, keys: readonly string[]) { for (const key of keys) delete tables[table][key]; },
        async setGlobal(value: unknown) { global = structuredClone(value); }, async close() {} };
    } }, async close() {}
  });
  ctx.provide(storage.storageBackendServiceKey("fixture"), {});
  await ctx.plugin(domain, { backend: "fixture" }).await();
  const workspace = await load("dsh-workspace");
  await ctx.plugin(workspace.default, {}).await();
  const controller = await load("dsh-api-session-controller");
  assert.deepEqual(controller.SessionController.inject.filter((name: string) => ctx.get(name) === undefined), []);
  await ctx.plugin(controller.default, {}).await();
  assert.ok(ctx.get("sessionController"));
}
