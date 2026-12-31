/**
 * Observe the pinned SPP prover worker and publish output openings.
 * Random samples stay in this worker until a transact proof finishes.
 * The SDK worker port is left unchanged.
 */
const CHANNEL = 'astrym-spp-prover-openings';
const source = new URL(self.location.href).searchParams.get('src');
let sourceUrl = null;
try {
  sourceUrl = source ? new URL(source) : null;
} catch {
  sourceUrl = null;
}
if (
  !sourceUrl
  || sourceUrl.origin !== self.location.origin
  || sourceUrl.pathname !== '/spp/dist/workers/prover-worker.js'
) {
  throw new Error('SPP prover opening worker requires the packaged prover worker');
}

const samples = [];
let plan = null;
const originalRandom = crypto.getRandomValues.bind(crypto);
crypto.getRandomValues = (view) => {
  const result = originalRandom(view);
  if (view && view.byteLength === 32) {
    samples.push(Array.from(new Uint8Array(view.buffer, view.byteOffset, 32)));
  }
  return result;
};

self.addEventListener('message', (event) => {
  const decoded = decodeTransactPlan(event.data);
  if (!decoded) return;
  plan = decoded;
  samples.length = 0;
});

const originalPost = self.postMessage.bind(self);
self.postMessage = (message, transfer) => {
  if (plan) {
    chrome.runtime.sendMessage({
      channel: 'astrym-spp-host-bridge',
      type: 'SPP_HOST_PROVER_CAPTURE',
      payload: {
        outputAmounts: plan.outputAmounts,
        recipientNoteKeys: plan.recipientNoteKeys,
        samples: samples.slice(),
      },
    });
    plan = null;
    samples.length = 0;
  }
  return originalPost(message, transfer);
};

await import(source);

function decodeTransactPlan(data) {
  const bytes = asBytes(data);
  if (!bytes) return null;
  try {
    const reader = new Reader(bytes);
    const variant = reader.u32();
    if (variant !== 1) return null;
    const afterHandler = reader.offset;
    reader.u64();
    reader.string();
    let requestVariant = reader.u32();
    if (requestVariant !== 1) {
      reader.offset = afterHandler;
      reader.u32();
      reader.string();
      requestVariant = reader.u32();
      if (requestVariant !== 1) return null;
    }
    reader.string();
    reader.string();
    reader.option(() => reader.string());
    reader.u32();
    reader.string();
    reader.string();
    reader.string();
    reader.string();
    reader.string();
    reader.string();
    reader.u32();
    const inputCount = Number(reader.u64());
    if (inputCount > 2) return null;
    for (let i = 0; i < inputCount; i += 1) reader.string();
    const outputAmounts = [reader.string(), reader.string()];
    const recipientNoteKeys = [reader.option(() => reader.string()), reader.option(() => reader.string())];
    return { outputAmounts, recipientNoteKeys };
  } catch {
    return null;
  }
}

function asBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
  }
  need(count) {
    if (this.offset + count > this.bytes.byteLength) throw new Error('short');
  }
  u32() {
    this.need(4);
    const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4).getUint32(0, true);
    this.offset += 4;
    return value;
  }
  u64() {
    this.need(8);
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 8);
    const value = view.getBigUint64(0, true);
    this.offset += 8;
    return value;
  }
  usize() {
    return this.u64();
  }
  string() {
    const length = Number(this.u64());
    if (length > 4096) throw new Error('long');
    this.need(length);
    const text = new TextDecoder().decode(this.bytes.subarray(this.offset, this.offset + length));
    this.offset += length;
    return text;
  }
  option(read) {
    this.need(1);
    const tag = this.bytes[this.offset];
    this.offset += 1;
    if (tag === 0) return null;
    if (tag !== 1) throw new Error('option');
    return read();
  }
}
