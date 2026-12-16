import { open } from 'node:fs/promises';

/**
 * Checks the Source 2 command framing without decoding entity data. A paused download can have a valid header,
 * so automatic imports also require a DEM_Stop command and complete payloads leading up to it.
 * This is a readiness check, not a replacement for the analyzer's validation of the payloads.
 */
export async function hasCompleteSource2Demo(filePath: string): Promise<boolean> {
  const file = await open(filePath, 'r');
  try {
    const { size: fileSize } = await file.stat();
    const buffer = Buffer.alloc(256 * 1024);
    let position = 0;
    let bufferStart = 0;
    let bufferEnd = 0;

    // Three uint32 varints (command, tick and length) fit in 15 bytes. Refill at the start of a
    // command, so even frames crossing a page boundary never require a Promise per byte.
    function readVarInt(): number | undefined {
      let value = 0;
      for (let index = 0; index < 5; index++) {
        if (position >= bufferEnd) return undefined;
        const byte = buffer[position++ - bufferStart];
        if (index === 4 && byte > 15) {
          return undefined;
        }
        value |= (byte & 127) << (index * 7);
        if ((byte & 128) === 0) {
          return value >>> 0;
        }
      }
      return undefined;
    }

    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    bufferEnd = bytesRead;
    if (bytesRead < 16 || buffer.toString('ascii', 0, 8) !== 'PBDEMS2\0') {
      return false;
    }
    position = 16;
    let firstCommand = true;
    while (position < fileSize) {
      if (position + 15 > bufferEnd && bufferEnd < fileSize) {
        const page = await file.read(buffer, 0, buffer.length, position);
        bufferStart = position;
        bufferEnd = position + page.bytesRead;
      }
      const command = readVarInt();
      const tick = readVarInt();
      if (command === undefined || tick === undefined) {
        return false;
      }
      const commandType = command & ~64; // DEM_IsCompressed
      if (firstCommand && commandType !== 1) {
        return false;
      }
      firstCommand = false;
      if (commandType === 0) {
        return true;
      }
      const payloadSize = readVarInt();
      if (payloadSize === undefined || payloadSize > fileSize - position) {
        return false;
      }
      position += payloadSize;
    }
    return false;
  } finally {
    await file.close();
  }
}
