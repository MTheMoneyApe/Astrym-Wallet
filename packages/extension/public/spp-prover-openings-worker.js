/**
 * Observe the pinned SPP prover worker and publish output openings.
 * Random samples stay in this worker until a transact proof finishes.
 * The SDK worker port is left unchanged.
 */
const PORT_HANDSHAKE = 'astrym-spp-openings-port';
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
let capturePort = null;
const originalRandom = crypto.getRandomValues.bind(crypto);
crypto.getRandomValues = (view) => {
  const result = originalRandom(view);
  if (view && view.byteLength === 32) {
    samples.push(Array.from(new Uint8Array(view.buffer, view.byteOffset, 32)));
  }
  return result;
};

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === PORT_HANDSHAKE && event.ports && event.ports[0]) {
    capturePort = event.ports[0];
    event.stopImmediatePropagation();
    return;
  }
  const decoded = decodeTransactPlan(event.data);
  if (!decoded) return;
  plan = decoded;
  samples.length = 0;
});

const originalPost = self.postMessage.bind(self);
self.postMessage = (message, transfer) => {
  if (plan) {
    // Dedicated workers have no chrome.runtime. The owning host passes a
    // MessagePort so only that host receives the openings it must relay.
    try {
      if (capturePort) {
        capturePort.postMessage({
          outputAmounts: plan.outputAmounts,
          recipientNoteKeys: plan.recipientNoteKeys,
          samples: samplesForVerification(plan, samples),
        });
      }
    } catch {
      // Capture must not block the prover response.
    }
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
    // gloo-worker request: u32 tag, u64 handler id, correlation string, request enum.
    const variant = reader.u32();
    if (variant !== 1) return null;
    reader.u64();
    reader.string();
    const requestVariant = reader.u32();
    // ProverWorkerRequest::Transact
    if (requestVariant !== 1) return null;
    // priv_key, encryption_pubkey, pool_root
    reader.string();
    reader.string();
    reader.string();
    // pool_address, token_address, ext_recipient, ext_amount, fee
    reader.string();
    reader.string();
    reader.string();
    reader.string();
    reader.string();
    const inputCount = Number(reader.u64());
    if (inputCount > 2) return null;
    for (let i = 0; i < inputCount; i += 1) {
      reader.string();
      reader.string();
      const pathLen = Number(reader.u64());
      if (pathLen > 64) return null;
      for (let j = 0; j < pathLen; j += 1) reader.string();
      reader.string();
    }
    const outputCount = Number(reader.u64());
    if (outputCount !== 2) return null;
    const outputAmounts = [];
    const recipientNoteKeys = [];
    const outputBlindings = [];
    for (let i = 0; i < 2; i += 1) {
      outputAmounts.push(reader.string());
      // Output blinding: 0x-prefixed big-endian hex. The openings are chosen
      // before the request reaches this worker, so read them from the request.
      const blinding = bigEndianHexToLittleEndianBytes(reader.string());
      if (!blinding) return null;
      outputBlindings.push(blinding);
      recipientNoteKeys.push(reader.option(() => reader.string()));
      reader.option(() => reader.string()); // recipient encryption key
    }
    return { outputAmounts, recipientNoteKeys, outputBlindings };
  } catch {
    return null;
  }
}

function sameSample(left, right) {
  if (!left || !right || left.length !== 32 || right.length !== 32) return false;
  for (let i = 0; i < 32; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function samplesForVerification(decoded, captured) {
  const kept = decoded.outputBlindings.slice();
  for (const sample of captured) {
    if (
      decoded.outputBlindings.some((blinding) => sameSample(sample, blinding))
      && !kept.some((existing) => sameSample(existing, sample))
    ) {
      kept.push(sample);
    }
  }
  return kept;
}

function bigEndianHexToLittleEndianBytes(value) {
  const hex = String(value).replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const out = [];
  for (let i = 31; i >= 0; i -= 1) out.push(Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return out;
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
