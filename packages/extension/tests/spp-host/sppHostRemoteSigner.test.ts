import { describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { SppHostRemoteSigner } from '../../src/spp-host/sppHostRemoteSigner.js';
import { runWithSppHostFeeScope } from '../../src/spp-host/sppHostFeeScope.js';
import { SPP_HOST_BRIDGE_CHANNEL } from '../../src/shared/sppHostBridge.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const REGISTRY = 'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6';
const liveRegister = 'AAAAAgAAAABEVZuPlPH0MiyHe+2FKk3Ona0ttll9kvQ7RohlZVupbgBgm60AY8OoAAAAAQAAAAAAAAAAAAAAAQAAAAAAAAAYAAAAAAAAAAHi6A+1maodROyDRVLDNfcncSU6oSwszdi+XSXvo6TMPwAAAAhyZWdpc3RlcgAAAAIAAAARAAAAAQAAAAMAAAAPAAAADmVuY3J5cHRpb25fa2V5AAAAAAANAAAAIKJx2JLWbH3mX5G0/YdDlcbPPGyVmG2coutICL9ZxdZZAAAADwAAAAhub3RlX2tleQAAAA0AAAAgwN1jOdLMFCLFETKkBgAwE6kdlF3uq4IAxePkK4ilHAIAAAAPAAAABW93bmVyAAAAAAAAEgAAAAAAAAAARFWbj5Tx9DIsh3vthSpNzp2tLbZZfZL0O0aIZWVbqW4AAAARAAAAAQAAAAMAAAAPAAAAGGVuY3J5cHRpb25fa2V5X3NpZ25hdHVyZQAAAA0AAABAQ9nE+oxmJOcAunnFDG1CHPAf8ooYfijfiusEQnxQKKGLTjDbgHmWwcPMYnON7Gc3+sPTNTxhGAiQ05uRkDOlAAAAAA8AAAAObm90ZV9rZXlfcHJvb2YAAAAAABEAAAABAAAAAwAAAA8AAAABYQAAAAAAAA0AAABADTNYVPcZtmaIExrVzU0g5QdwkpELVsO5OI51aL+1HAUBaEFbEWlFIAqpa4Pr02CUWTB1vizTNLIWiMWYxbgxVAAAAA8AAAABYgAAAAAAAA0AAACAC3GcDaj7Dsa26PweOJeBilptSAvBzfo4UXSQFrfIqPUiBig2/6q7WLdbWmHkZYpatrQYT8iqfrqIWddj8DyBJi81p8rWoc4JIkloSHFZ7Cn/sfgtsa3IpGbBcclcpyikCz+oVxKijgOKnHiexmR7HJS6QYbIA2RdLOv4dgCJk5AAAAAPAAAAAWMAAAAAAAANAAAAQCI6eYpJRi0jGamo0Nfdz9WVuUFyli1/03KURX8HUuPbBWmx6Bbo04zwymKGA1TP4Ru/hGx61ZqX+iT/BT+2sfMAAAAPAAAAD293bmVyX3NpZ25hdHVyZQAAAAANAAAAQHK+8QC3gbF0njwYhQsyAcy5zPZq6d+LdxJZdOsUB/7UQL+3XWNMuFKTmd4LJYrqBzo5NFU1c+ECcp9sdS53YgIAAAABAAAAAAAAAAAAAAAB4ugPtZmqHUTsg0VSwzX3J3ElOqEsLM3Yvl0l76OkzD8AAAAIcmVnaXN0ZXIAAAACAAAAEQAAAAEAAAADAAAADwAAAA5lbmNyeXB0aW9uX2tleQAAAAAADQAAACCicdiS1mx95l+RtP2HQ5XGzzxslZhtnKLrSAi/WcXWWQAAAA8AAAAIbm90ZV9rZXkAAAANAAAAIMDdYznSzBQixREypAYAMBOpHZRd7quCAMXj5CuIpRwCAAAADwAAAAVvd25lcgAAAAAAABIAAAAAAAAAAERVm4+U8fQyLId77YUqTc6drS22WX2S9DtGiGVlW6luAAAAEQAAAAEAAAADAAAADwAAABhlbmNyeXB0aW9uX2tleV9zaWduYXR1cmUAAAANAAAAQEPZxPqMZiTnALp5xQxtQhzwH/KKGH4o34rrBEJ8UCihi04w24B5lsHDzGJzjexnN/rD0zU8YRgIkNObkZAzpQAAAAAPAAAADm5vdGVfa2V5X3Byb29mAAAAAAARAAAAAQAAAAMAAAAPAAAAAWEAAAAAAAANAAAAQA0zWFT3GbZmiBMa1c1NIOUHcJKRC1bDuTiOdWi/tRwFAWhBWxFpRSAKqWuD69NglFkwdb4s0zSyFojFmMW4MVQAAAAPAAAAAWIAAAAAAAANAAAAgAtxnA2o+w7Gtuj8HjiXgYpabUgLwc36OFF0kBa3yKj1IgYoNv+qu1i3W1ph5GWKWra0GE/Iqn66iFnXY/A8gSYvNafK1qHOCSJJaEhxWewp/7H4LbGtyKRmwXHJXKcopAs/qFcSoo4Dipx4nsZkexyUukGGyANkXSzr+HYAiZOQAAAADwAAAAFjAAAAAAAADQAAAEAiOnmKSUYtIxmpqNDX3c/VlblBcpYtf9NylEV/B1Lj2wVpsegW6NOM8MpihgNUz+Ebv4RsetWal/ok/wU/trHzAAAADwAAAA9vd25lcl9zaWduYXR1cmUAAAAADQAAAEByvvEAt4GxdJ48GIULMgHMucz2aunfi3cSWXTrFAf+1EC/t11jTLhSk5neCyWK6gc6OTRVNXPhAnKfbHUud2ICAAAAAAAAAAEAAAAAAAAABAAAAAYAAAABq8BFf2eNF5shvTWB1458F4AC6+cOxCXFqqaSvWc7J/cAAAAUAAAAAQAAAAYAAAAB4ugPtZmqHUTsg0VSwzX3J3ElOqEsLM3Yvl0l76OkzD8AAAAUAAAAAQAAAAdK1T87aShuIfsMnVK4XE+Z2qz3sfl7k5xwglvMbYU9jQAAAAdNHAA+knyB5/9VHq5ojxzct7kKzphjWoMatM1Xpso9vAAAAAEAAAAGAAAAAeLoD7WZqh1E7INFUsM19ydxJTqhLCzN2L5dJe+jpMw/AAAAEAAAAAEAAAACAAAADwAAAAxSZWdpc3RyYXRpb24AAAASAAAAAAAAAABEVZuPlPH0MiyHe+2FKk3Ona0ttll9kvQ7RohlZVupbgAAAAEB4PINAAAAAAAAAQgAAAAAAGCbSQAAAAA=';
const POOL = 'CAMWBUWHYXEGBM3Q7M5DBGW7LLJL3I4QGANQEZFEWLRNTOJMTT2WG24U';

function txXdr(fee: string): string {
  const ext = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('ext_amount'),
      val: nativeToScVal(10n, { type: 'i256' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('recipient'),
      val: Address.fromString(ACCOUNT).toScVal(),
    }),
  ]);
  return new TransactionBuilder(new Account(ACCOUNT, '1'), {
    fee,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [xdr.ScVal.scvBytes(Buffer.from([1])), ext, Address.fromString(ACCOUNT).toScVal()],
    }))
    .setTimeout(30)
    .build()
    .toXDR();
}

describe('SppHostRemoteSigner', () => {
  const stellarAddress = 'GCAYPTSHBZPEI273NCQXVBPOFSBONLLWZBKYSRHRLQZQM6MZWVT5MTS7';

  it('rejects a response for a different signing operation with the same id', async () => {
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 77,
      send: async ({ id }) => ({
        channel: SPP_HOST_BRIDGE_CHANNEL, type: 'SPP_HOST_SIGN_RESULT', id,
        ok: true, kind: 'transaction', signatureBase64: 'unexpected', signerAddress: stellarAddress,
      }),
    });
    await expect(signer.signMessage('challenge')).rejects.toThrow(/unexpected signature kind/);
  });

  it('routes signTransaction to SW and maps signedTxXdr', async () => {
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: message.id,
      ok: true,
      kind: 'transaction',
      signatureBase64: 'signed-xdr-base64',
      signerAddress: stellarAddress,
    }));

    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: 'Test SDF Network ; September 2015',
      prepareGeneration: 77,
      send,
    });

    const result = await runWithSppHostFeeScope({
      operation: 'deposit',
      approvedMaxFeeStroops: '8000000',
      minResourceFeeStroops: null,
      allowedContractId: POOL,
      networkPassphrase: Networks.TESTNET,
    }, () => signer.signTransaction(txXdr('100')));
    expect(result).toEqual({
      signedTxXdr: 'signed-xdr-base64',
      signerAddress: stellarAddress,
    });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0].payload.kind).toBe('transaction');
    expect(send.mock.calls[0]![0].payload.prepareGeneration).toBe(77);
  });

  it('marks storage unlock signatures separately and forwards only the one-shot permit', async () => {
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: message.id,
      ok: true,
      kind: 'message',
      signatureBase64: 'signed-message-base64',
      signerAddress: stellarAddress,
    }));
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 80,
      send,
    });
    const result = await signer.signStorageUnlockMessage(
      'Stellar Private Payments storage unlock v1',
      '7c1d5f52-8f9d-4b0a-8e3b-76d7b8b7e4d1',
      { address: stellarAddress, networkPassphrase: Networks.TESTNET },
    );
    expect(result).toEqual({
      signedMessage: 'signed-message-base64',
      signerAddress: stellarAddress,
    });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0].payload).toMatchObject({
      kind: 'message',
      authorization: 'storage_unlock',
      storageUnlockApprovalToken: '7c1d5f52-8f9d-4b0a-8e3b-76d7b8b7e4d1',
      prepareGeneration: 80,
    });
  });

  it('fails closed when SW refuses', async () => {
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: message.id,
      ok: false,
      code: 'NYM_REQUIRED',
      message: 'Nym required',
    }));
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: 'Test SDF Network ; September 2015',
      prepareGeneration: 78,
      send,
    });
    await expect(signer.signMessage('hi')).rejects.toThrow(/NYM_REQUIRED/);
  });

  it('refuses an over-ceiling fee on the host path before forwarding', async () => {
    const send = vi.fn();
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 79,
      send,
    });
    await expect(runWithSppHostFeeScope({
      operation: 'deposit',
      approvedMaxFeeStroops: '8000000',
      minResourceFeeStroops: '8718236',
      allowedContractId: POOL,
      networkPassphrase: Networks.TESTNET,
    }, () => signer.signTransaction(txXdr('100')))).rejects.toThrow(/minResourceFee/);
    expect(send).not.toHaveBeenCalled();
  });
it('tightens an over-cap register envelope before forwarding it for signature', async () => {
    const live = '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';
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: message.id,
      ok: true,
      kind: 'transaction',
      signatureBase64: 'signed-xdr-base64',
      signerAddress: stellarAddress,
    }));
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 81,
      send,
    });
    await runWithSppHostFeeScope({
      operation: 'register_public_keys',
      approvedMaxFeeStroops: '5000000',
      minResourceFeeStroops: null,
      allowedContractId: REGISTRY,
      networkPassphrase: Networks.TESTNET,
    }, () => signer.signTransaction(live));
    expect(send).toHaveBeenCalledOnce();
    const forwarded = send.mock.calls[0]![0].payload.input as string;
    expect(forwarded).not.toBe(live);
    const tx = (xdr.TransactionEnvelope.fromXDR(forwarded, 'base64') as unknown as { v1: { tx: { fee: number; ext: { sorobanData: { resourceFee: bigint } } } } }).v1.tx;
    expect(tx.fee).toBe(5_000_000);
    expect(tx.ext.sorobanData.resourceFee).toBe(4_999_900n);
  });

  it('still refuses an over-cap register envelope whose resource fee cannot fit under the cap', async () => {
    const env = xdr.TransactionEnvelope.fromXDR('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', 'base64');
    // Pretend the SDK rent margin is absent by making resourceFee ~= tx.fee with
    // a footprint that has no extendable entries: tightening must refuse.
    const sd = (env as unknown as { v1: { tx: { ext: { sorobanData: { resources: { footprint: { readOnly: unknown[]; readWrite: unknown[] } } } } } } }).v1.tx.ext.sorobanData;
    sd.resources.footprint.readOnly = [];
    sd.resources.footprint.readWrite = [];
    const send = vi.fn();
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 82,
      send,
    });
    await expect(runWithSppHostFeeScope({
      operation: 'register_public_keys',
      approvedMaxFeeStroops: '5000000',
      minResourceFeeStroops: null,
      allowedContractId: REGISTRY,
      networkPassphrase: Networks.TESTNET,
    }, () => signer.signTransaction(env.toXDR('base64')))).rejects.toThrow(/rent margin/);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not tighten a register envelope outside a register fee scope', async () => {
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: message.id,
      ok: true,
      kind: 'transaction',
      signatureBase64: 'signed-xdr-base64',
      signerAddress: stellarAddress,
    }));
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 83,
      send,
    });
    await runWithSppHostFeeScope({
      operation: 'deposit',
      approvedMaxFeeStroops: '15000000',
      minResourceFeeStroops: null,
      allowedContractId: POOL,
      networkPassphrase: Networks.TESTNET,
    }, () => signer.signTransaction(liveRegister));
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0].payload.input).toBe(liveRegister);
  });
it('tightens an over-cap deposit transact envelope under the 15,000,000 cap before forwarding', async () => {
    const env = xdr.TransactionEnvelope.fromXDR(txXdr('100'), 'base64') as unknown as {
      v1: { tx: { fee: number; ext: xdr.TransactionExt } };
    };
    const contract = Address.fromString(POOL).toScAddress();
    const readOnly: xdr.LedgerKey[] = [];
    for (let i = 0; i < 8; i += 1) {
      readOnly.push(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, i + 1) })));
    }
    env.v1.tx.fee = 23_684_653;
    env.v1.tx.ext = xdr.TransactionExt.sorobanData(
      new xdr.SorobanTransactionData({
        ext: xdr.SorobanTransactionDataExt.v0(),
        resources: new xdr.SorobanResources({
          footprint: new xdr.LedgerFootprint({ readOnly, readWrite: [] }),
          instructions: 1,
          diskReadBytes: 0,
          writeBytes: 0,
        }),
        resourceFee: 23_684_553n,
      }),
    );
    const overCap = (env as unknown as xdr.TransactionEnvelope).toXDR('base64');
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: message.id,
      ok: true,
      kind: 'transaction',
      signatureBase64: 'signed-deposit-xdr',
      signerAddress: stellarAddress,
    }));
    const signer = new SppHostRemoteSigner({
      stellarAddress,
      networkPassphrase: Networks.TESTNET,
      prepareGeneration: 84,
      send,
    });
    await runWithSppHostFeeScope({
      operation: 'deposit',
      approvedMaxFeeStroops: '15000000',
      minResourceFeeStroops: null,
      allowedContractId: POOL,
      networkPassphrase: Networks.TESTNET,
    }, () => signer.signTransaction(overCap));
    expect(send).toHaveBeenCalledOnce();
    const forwarded = send.mock.calls[0]![0].payload.input as string;
    const tx = (xdr.TransactionEnvelope.fromXDR(forwarded, 'base64') as unknown as {
      v1: { tx: { fee: number; ext: { sorobanData: { resourceFee: bigint } } } };
    }).v1.tx;
    expect(tx.fee).toBe(15_000_000);
    expect(tx.ext.sorobanData.resourceFee).toBe(14_999_900n);
  });
});
