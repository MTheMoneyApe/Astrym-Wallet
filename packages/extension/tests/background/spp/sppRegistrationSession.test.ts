import { Buffer } from 'buffer';
import { describe, expect, it, vi } from 'vitest';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  withRegistrationSession, registrationFor, recordRegistrationEnvelope, takeRegistrationSubmission,
} from '../../../src/background/spp/sppRegistrationSession.js';

// The core signer suite exercises the real receipt and signed-envelope checks.
vi.mock('@solanym/wallet-core/src/stellar/spp/SppWalletSignerAdapter.js', () => ({
  openRegistrationPermit: () => ({}), closeRegistrationPermit: vi.fn(),
  assertRegistrationPermit: vi.fn(), claimSignedRegistration: vi.fn(),
}));

const key = Keypair.random();
const account = key.publicKey();
const view = { binding: { account, generation: 1 } } as Parameters<typeof withRegistrationSession>[0];
const tx = new TransactionBuilder(new Account(account, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.manageData({ name: 'offline', value: 'fixture' })).setTimeout(60).build();
tx.sign(key);
const envelope = tx.toXDR();
const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: { transaction: envelope } });

describe('registration submission reservation', () => {
  it('rejects mismatches and admits just one concurrent submission', async () => {
    await withRegistrationSession(view, async () => {}, async session => {
      expect(() => registrationFor(account, 2)).toThrow();
      expect(() => registrationFor(Keypair.random().publicKey(), 1)).toThrow();
      expect(await takeRegistrationSubmission(body)).toBeNull();
      recordRegistrationEnvelope(session, envelope, async () => {});
      expect(() => recordRegistrationEnvelope(session, envelope, async () => {})).toThrow();
      expect(await takeRegistrationSubmission(body.replace(envelope, 'different'))).toBeNull();
      expect(await takeRegistrationSubmission('[' + body + ']')).toBeNull();
      expect(await Promise.all([takeRegistrationSubmission(body), takeRegistrationSubmission(body)]))
        .toEqual([body, null]);
      expect(session.hash).toEqual(Buffer.from(tx.hash()).toString('hex'));
    });
    expect(await takeRegistrationSubmission(body)).toBeNull();
  });

  it('fails closed on revocation during final check', async () => {
    let revoked = false;
    await withRegistrationSession(view, async () => { if (revoked) throw new Error('revoked'); }, async session => {
      recordRegistrationEnvelope(session, envelope, async () => {});
      revoked = true;
      await expect(takeRegistrationSubmission(body)).rejects.toThrow('revoked');
      expect(session.submitted).toBe(false);
      expect(await takeRegistrationSubmission(body)).toBeNull();
    });
  });
});
