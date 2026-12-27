// Bytes through one of the browser's streams, such as DecompressionStream.
export async function pipeBytes(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
) {
  const body = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(body).arrayBuffer());
}
