import { describe, expect, it } from 'vitest';
import { translate } from '../../src/popup/i18n/messages.js';
import {
  explainSppStatus,
  sppSendSteps,
  sppStatus,
  sppStatusLooksCancelled,
} from '../../src/shared/sppStatusText.js';

describe('explainSppStatus', () => {
  it('translates status codes and legacy Spanish into English keys', () => {
    const coded = explainSppStatus(sppStatus('UNLOCK_CANCELLED'));
    const legacy = explainSppStatus('El importe debe ser mayor que cero.');
    const economics = explainSppStatus(
      'BLOCKED SPP_POOL_ECONOMICS_NOT_VERIFIED: public_amount = ext_amount',
      'SPP_POOL_ECONOMICS_NOT_VERIFIED',
    );
    expect(coded.key).toBe('Storage approval was cancelled. You can try again.');
    expect(legacy.key).toBe('The amount must be greater than zero.');
    expect(economics.key).toBe('Private payments are not available yet.');
    expect(translate('en', coded.key)).not.toMatch(/[áéíóúñ¿¡]/);
    expect(translate('en', legacy.key)).toBe('The amount must be greater than zero.');
    expect(translate('es', coded.key)).toMatch(/almacenamiento/i);
    expect(sppStatusLooksCancelled('SPP storage unlock cancelled by the user.', 'unlock-cancelled')).toBe(true);
  });

  it('keeps catalog copy and hides unmatched host text', () => {
    expect(explainSppStatus('Enter an amount and, if needed, a recipient.').key).toBe(
      'Enter an amount and, if needed, a recipient.',
    );
    const raw = explainSppStatus('sdk panic: note commitment mismatch');
    expect(raw.key).toBe('Private send could not continue. Try again.');
    expect(raw.key).not.toContain('sdk panic');
    expect(explainSppStatus('SPPMSG:NOT_A_REAL_CODE').key).toBe(
      'Private send could not continue. Try again.',
    );
  });
});

describe('sppSendSteps', () => {
  it('walks preparing, proof, then ready', () => {
    expect(sppSendSteps({ preparePhase: 'initializing_session', proving: false }).preparing).toBe('current');
    expect(sppSendSteps({ preparePhase: 'ready', proving: true })).toEqual({
      preparing: 'done',
      proving: 'current',
      ready: 'upcoming',
    });
    expect(sppSendSteps({ preparePhase: 'ready', proving: false }).ready).toBe('current');
  });
});
