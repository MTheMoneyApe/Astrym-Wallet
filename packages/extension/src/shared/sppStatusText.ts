/**
 * Stable SPP status codes for the host and background.
 * The popup translates `SPPMSG:` codes and known legacy strings.
 * English UI never renders raw Spanish copy or unmatched host text.
 */

import { hasUiMessage } from '../popup/i18n/messages.js';

export function sppStatus(code: string, detail?: string): string {
  if (!detail) return `SPPMSG:${code}`;
  const safe = detail.replaceAll('|', '/').replaceAll('\n', ' ').slice(0, 180);
  return `SPPMSG:${code}|${safe}`;
}

export type SppStatusExplanation = {
  key: string;
  vars?: Record<string, string | number>;
};

const CODE_KEYS: Record<string, string> = {
  WEB_ORIGIN: 'Open https://astrym-wallet.vercel.app/webapp.html in a secure top-level tab.',
  BRIDGE_UNAVAILABLE: 'Reopen the wallet and reconnect Nym. The private session is unavailable.',
  LOCKS_REQUIRED: 'This browser lacks Web Locks. Keep your wallet data and use a supported browser.',
  STORAGE_OWNER: 'Switch to the account that created this encrypted storage.',
  REGISTRY_SYNC_FAILED: 'Registry sync failed. Check Nym and try again.',
  WAITING: 'Connect Nym to prepare private send.',
  OPENING_HOST: 'Opening the private send page…',
  RECOVERING: 'Getting private send ready…',
  NYM_LOST: 'Nym disconnected. Private send is paused until you connect again.',
  CHECKING_FILES: 'Checking private send files…',
  START_FAILED: 'Private send could not start. Try again.',
  FILES_MISSING: 'Private send files are missing.',
  FILES_READY: 'Private send files are ready.',
  SETUP_INCOMPLETE: 'Private send setup is incomplete.',
  POOL_MISSING: 'A pool address is missing from the setup.',
  UNLOCK_WALLET: 'Unlock your wallet before private send can continue.',
  PREPARING: 'Preparing private send…',
  PREPARING_BALANCE: 'Preparing your private balance…',
  SETUP_FAILED: 'Private send setup did not finish. Try again.',
  READY: 'Private send is ready.',
  PAGE_CLOSED: 'The private send page could not be opened. Try again.',
  NYM_REQUIRED: 'Connect Nym to use private send.',
  NOT_READY: 'Finish private send setup before continuing.',
  BALANCE_UNAVAILABLE: 'Your private balance could not be read. Try again.',
  LOOKUP_FAILED: 'That recipient could not be looked up. Try again.',
  PAGE_UNREACHABLE: 'The private send page is not open. Try again.',
  UNLOCK_CANCELLED: 'Storage approval was cancelled. You can try again.',
  AMOUNT_FORMAT: 'Enter a positive XLM amount with up to 7 decimal places.',
  AMOUNT_POSITIVE: 'The amount must be greater than zero.',
  PAYMENTS_SOON: 'Private payments are not available yet.',
  UNKNOWN_RESULT: 'Check the private send page before trying again.',
  INSUFFICIENT_BALANCE: 'There is not enough private balance for this send.',
  COULD_NOT_CONTINUE: 'Private send could not continue. Try again.',
  REGISTRATION_HELD: 'Registration held: there is no Registration v1 signature yet',
};

const LEGACY_EXACT: Record<string, keyof typeof CODE_KEYS> = {
  'SPP en espera. Conecta Nym para preparar pagos privados.': 'WAITING',
  'El importe debe ser un número positivo de XLM con hasta 7 decimales.': 'AMOUNT_FORMAT',
  'El importe debe ser mayor que cero.': 'AMOUNT_POSITIVE',
  'SPP storage unlock cancelled by the user.': 'UNLOCK_CANCELLED',
  'Nym debe estar conectado para consultas SPP de cuenta.': 'NYM_REQUIRED',
  'Host no devolvió snapshot de cuenta SPP.': 'BALANCE_UNAVAILABLE',
  'Host no devolvió lookup de destinatario.': 'LOOKUP_FAILED',
  'No se pudo contactar spp-host para la consulta de cuenta.': 'PAGE_UNREACHABLE',
  'spp-host no respondió un resultado de cuenta SPP válido.': 'PAGE_UNREACHABLE',
  'No se pudo contactar spp-host. Abre el host SPP con Nym conectado.': 'PAGE_UNREACHABLE',
  'spp-host no respondió un resultado SPP válido.': 'PAGE_UNREACHABLE',
  'Consultas SPP de cuenta requieren Nym conectado (fail-closed).': 'NYM_REQUIRED',
  'Account surface no está vinculado. Espera write_pool_ready / PrivatePool en el host.': 'NOT_READY',
  'Recuperando preparación SPP vigente…': 'RECOVERING',
  'Recuperando estado de la generación SPP vigente…': 'RECOVERING',
  'Auto-prepare abortado: Nym ya no está conectado.': 'NYM_LOST',
  'Comprobando SDK SPP empaquetado…': 'CHECKING_FILES',
  'Probe SPP falló': 'START_FAILED',
  'WASM SPP no inicializó': 'START_FAILED',
  'circuitsBaseUrl ausente tras el probe': 'FILES_MISSING',
  'No se pudo cargar circuits.json empaquetado': 'FILES_MISSING',
  'ContractConfig inválido — corrige deployments.json': 'SETUP_INCOMPLETE',
  'ContractConfig sin pool habilitado (C…). Añade pools[].enabled=true o elige un C… válido.': 'POOL_MISSING',
  'Desbloquea una cuenta Stellar activa en Astrym antes de inicializar el almacenamiento SPP.': 'UNLOCK_WALLET',
  'La sesión SPP no quedó ready': 'SETUP_FAILED',
  'Sesión solo lectura lista. Preparando PrivatePool de escritura…': 'PREPARING_BALANCE',
  'Creando PrivatePool con firmante remoto vía Nym…': 'PREPARING_BALANCE',
  'Write pool no quedó registrado tras initializeWritePoolForNym (fail-closed).': 'SETUP_FAILED',
  'Auto-prepare SPP falló': 'SETUP_FAILED',
  'Abriendo host SPP interno…': 'OPENING_HOST',
  'No se pudo abrir el host SPP interno': 'PAGE_CLOSED',
  'Nym desconectado. SPP pausado hasta la próxima conexión.': 'NYM_LOST',
  'Registro retenido: aún no hay firma Registration v1': 'REGISTRATION_HELD',
};

const CODE_ALIASES: Record<string, keyof typeof CODE_KEYS> = {
  'unlock-cancelled': 'UNLOCK_CANCELLED',
  NYM_REQUIRED: 'NYM_REQUIRED',
  NOT_SELECTED: 'NYM_REQUIRED',
  SESSION_NOT_READY: 'NOT_READY',
  HOST_UNAVAILABLE: 'PAGE_UNREACHABLE',
  INVALID_REQUEST: 'AMOUNT_FORMAT',
  BROADCAST_AWAITING_APPROVAL: 'PAYMENTS_SOON',
  PAYMENTS_UNAVAILABLE: 'PAYMENTS_SOON',
  SPP_POOL_ECONOMICS_NOT_VERIFIED: 'PAYMENTS_SOON',
  SUBMISSION_UNKNOWN: 'UNKNOWN_RESULT',
  unknown: 'UNKNOWN_RESULT',
  INSUFFICIENT_BALANCE: 'INSUFFICIENT_BALANCE',
  RPC_FAILED: 'COULD_NOT_CONTINUE',
  EXECUTION_FAILED: 'COULD_NOT_CONTINUE',
  UNAUTHORIZED: 'COULD_NOT_CONTINUE',
  DUPLICATE_EXECUTION: 'COULD_NOT_CONTINUE',
};

function fromCodeName(name: keyof typeof CODE_KEYS): SppStatusExplanation {
  return { key: CODE_KEYS[name] ?? CODE_KEYS['COULD_NOT_CONTINUE']! };
}

export function explainSppStatus(
  message: string | null | undefined,
  code?: string | null,
): SppStatusExplanation {
  const trimmed = message?.trim() ?? '';
  const coded = /^SPPMSG:([A-Z0-9_]+)(?:\|([\s\S]*))?$/.exec(trimmed);
  if (coded) {
    const statusCode = coded[1] ?? '';
    const named = CODE_KEYS[statusCode];
    if (named) return { key: named };
  }

  const legacy = LEGACY_EXACT[trimmed];
  if (legacy) return fromCodeName(legacy);

  if (/^circuitLock:/i.test(trimmed)) return fromCodeName('FILES_MISSING');
  if (/Ej\.:/.test(trimmed)) return fromCodeName('FILES_MISSING');
  if (/^Construyendo sesión SPP/.test(trimmed)) return fromCodeName('PREPARING');
  if (/^SESSION write_pool_ready/.test(trimmed)) return fromCodeName('READY');
  if (/write_pool_ready requerido/.test(trimmed)) return fromCodeName('NOT_READY');
  if (trimmed.includes('SPP_POOL_ECONOMICS_NOT_VERIFIED') || code === 'SPP_POOL_ECONOMICS_NOT_VERIFIED') {
    return fromCodeName('PAYMENTS_SOON');
  }
  if (code === 'unlock-cancelled' || /storage unlock cancelled/i.test(trimmed)) {
    return fromCodeName('UNLOCK_CANCELLED');
  }
  if (code === 'BROADCAST_AWAITING_APPROVAL' || trimmed.includes('SPP_BROADCAST_AWAITING_APPROVAL')) {
    return fromCodeName('PAYMENTS_SOON');
  }
  if (/insufficient|saldo insuficiente/i.test(trimmed)) return fromCodeName('INSUFFICIENT_BALANCE');

  const alias = code ? CODE_ALIASES[code] : undefined;
  if (alias) return fromCodeName(alias);

  if (trimmed && hasUiMessage(trimmed)) return { key: trimmed };
  return fromCodeName('COULD_NOT_CONTINUE');
}

export function sppStatusLooksCancelled(
  message: string | null | undefined,
  code?: string | null,
): boolean {
  return explainSppStatus(message, code).key === CODE_KEYS['UNLOCK_CANCELLED'];
}

export type SppStepState = 'upcoming' | 'current' | 'done';

/** Preparing → Generating proof → Ready. Only one step is current. */
export function sppSendSteps(input: {
  preparePhase: string;
  proving: boolean;
}): { preparing: SppStepState; proving: SppStepState; ready: SppStepState } {
  if (input.proving) {
    return { preparing: 'done', proving: 'current', ready: 'upcoming' };
  }
  if (input.preparePhase === 'ready') {
    return { preparing: 'done', proving: 'upcoming', ready: 'current' };
  }
  return { preparing: 'current', proving: 'upcoming', ready: 'upcoming' };
}
