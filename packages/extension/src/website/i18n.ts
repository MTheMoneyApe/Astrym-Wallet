export type Language = 'es' | 'en' | 'zh';

export const HTML_KEYS = new Set(['extension_step2', 'extension_step3', 'extension_step4']);

export const translations: Record<Language, Record<string, string>> = {
  es: {
    nav_menu: 'Menú',
    nav_label: 'Navegación principal',
    nav_try: 'Probar Astrym',
    nav_status: 'Estado',
    nav_wallet: 'Abrir wallet',
    hero_title: 'Privacidad con ingeniería cuidadosa.',
    hero_lede: 'Astrym es una wallet experimental de autocustodia construida sobre Stellar. Puedes explorar las distintas superficies de prueba y consultar el estado real del desarrollo.',
    hero_status: 'EN DESARROLLO ACTIVO',
    hero_open: 'Abrir Astrym Webapp',
    hero_try: 'Probar las versiones ↘',
    hero_code: 'Explorar el código ↗',
    try_kicker: '01 · PRUEBA ASTRYM',
    try_title: 'Elige cómo quieres probarlo',
    try_lede: 'Son tres superficies distintas. La webapp y la PWA usan el preview experimental; la extensión se compila localmente desde el repositorio.',
    web_title: 'Astrym Webapp',
    web_body: 'Abre la wallet en una pestaña del navegador, en formato de aplicación completa. No necesitas instalar una extensión.',
    web_cta: 'Probar Webapp ↗',
    web_note: 'Preview experimental · Stellar Testnet',
    extension_title: 'Extensión de navegador',
    extension_body: 'Prepara la extensión MV3 para Chrome o Chromium. Descarga el código, instala dependencias y genera el paquete localmente.',
    extension_step1: 'Descarga o clona el repositorio.',
    extension_step2: 'Ejecuta <code>pnpm install</code>.',
    extension_step3: 'Ejecuta <code>pnpm --filter @solanym/extension build</code>.',
    extension_step4: 'Carga <code>packages/extension/dist</code> en <code>chrome://extensions</code> con el modo desarrollador.',
    extension_cta: 'Código e instrucciones ↗',
    extension_note: 'No hay todavía un instalador público de Chrome Web Store.',
    android_title: 'Android · PWA',
    android_body: 'Abre la Webapp en Chrome para Android y añádela a la pantalla de inicio. Se instala como PWA; no es un APK nativo.',
    android_step1: 'Abre la Webapp desde tu móvil.',
    android_step2: 'Abre el menú ⋮ de Chrome.',
    android_step3: 'Selecciona «Instalar aplicación» o «Añadir a pantalla de inicio».',
    android_cta: 'Abrir PWA en Android ↗',
    android_note: 'Preview experimental · requiere navegador compatible.',
    hero_install: 'Instalar PWA (Android / iOS)',
    try_warning: 'Aviso: utiliza únicamente una wallet desechable de Stellar Testnet. No introduzcas frases semilla con fondos reales. Estas versiones son experimentales y no están certificadas para producción.',
    status_kicker: '02 · ESTADO HONESTO',
    status_title: 'Investigación, implementación y validación',
    stellar_title: 'Stellar first',
    stellar_body: 'La arquitectura actual prioriza Stellar y el desarrollo controlado sobre Testnet.',
    privacy_title: 'Privacidad de red',
    privacy_body: 'La integración de transporte privado se valida por separado. No se presenta como anonimato garantizado ni como protección universal del tráfico.',
    payments_title: 'Pagos privados',
    payments_body: 'El runtime, los artefactos criptográficos y el flujo extremo a extremo siguen sujetos a validación reproducible antes de anunciar disponibilidad.',
    status_disclaimer: 'Astrym sigue siendo software experimental. Esta página es informativa: no solicita claves ni habilita transacciones. No debe utilizarse con fondos reales.',
    footer_note: 'Software experimental · Solo Stellar Testnet',
    footer_wallet: 'Abrir webapp',
    install_title: 'Instalar en Android / iOS',
    install_body: 'Pulsa el menú ⋮ del navegador → Añadir a pantalla de inicio / Instalar app',
    install_close: 'Entendido',
  },
  en: {
    nav_menu: 'Menu',
    nav_label: 'Main',
    nav_try: 'Try Astrym',
    nav_status: 'Status',
    nav_wallet: 'Open wallet',
    hero_title: 'Privacy, engineered with care.',
    hero_lede: 'Astrym is an experimental self-custody wallet built on Stellar. Explore the available test surfaces and check the actual state of development.',
    hero_status: 'ACTIVE DEVELOPMENT',
    hero_open: 'Open Astrym Webapp',
    hero_try: 'Try the builds ↘',
    hero_code: 'Explore the code ↗',
    try_kicker: '01 · TRY ASTRYM',
    try_title: 'Choose how you want to try it',
    try_lede: 'These are three distinct surfaces. The webapp and PWA use the experimental preview; the browser extension is built locally from the repository.',
    web_title: 'Astrym Webapp',
    web_body: 'Open the wallet in a browser tab as a full-page application. No browser extension required.',
    web_cta: 'Try Webapp ↗',
    web_note: 'Experimental preview · Stellar Testnet',
    extension_title: 'Browser extension',
    extension_body: 'Prepare the MV3 extension for Chrome or Chromium. Download the source, install dependencies and build the package locally.',
    extension_step1: 'Download or clone the repository.',
    extension_step2: 'Run <code>pnpm install</code>.',
    extension_step3: 'Run <code>pnpm --filter @solanym/extension build</code>.',
    extension_step4: 'Load <code>packages/extension/dist</code> in <code>chrome://extensions</code> with Developer mode enabled.',
    extension_cta: 'Source & instructions ↗',
    extension_note: 'There is no public Chrome Web Store installer yet.',
    android_title: 'Android · PWA',
    android_body: 'Open the Webapp in Chrome for Android and add it to your home screen. It installs as a PWA; it is not a native APK.',
    android_step1: 'Open the Webapp on your phone.',
    android_step2: "Open Chrome's ⋮ menu.",
    android_step3: 'Choose “Install app” or “Add to Home screen”.',
    android_cta: 'Open Android PWA ↗',
    android_note: 'Experimental preview · compatible browser required.',
    hero_install: 'Install PWA (Android / iOS)',
    try_warning: 'Important: use only a disposable Stellar Testnet wallet. Never enter a seed phrase holding real funds. These builds are experimental and are not production-certified.',
    status_kicker: '02 · HONEST STATUS',
    status_title: 'Research, implementation and validation',
    stellar_title: 'Stellar first',
    stellar_body: 'The current architecture prioritizes Stellar and controlled development on Testnet.',
    privacy_title: 'Network privacy',
    privacy_body: 'Private transport integration is being validated separately. It is not presented as guaranteed anonymity or universal traffic protection.',
    payments_title: 'Private payments',
    payments_body: 'The runtime, cryptographic artifacts and end-to-end flow still require reproducible validation before availability is announced.',
    status_disclaimer: 'Astrym remains experimental software. This page is informational: it does not request keys or enable transactions. Do not use it with real funds.',
    footer_note: 'Experimental software · Stellar Testnet only',
    footer_wallet: 'Open webapp',
    install_title: 'Install on Android / iOS',
    install_body: 'Open your browser menu ⋮ → Add to Home Screen / Install app',
    install_close: 'Got it',
  },
  zh: {
    nav_menu: "菜单",
    nav_label: "主导航",
    nav_try: "体验 Astrym",
    nav_status: "开发状态",
    nav_wallet: "打开钱包",
    hero_title: "用心打造隐私保护。",
    hero_lede: "Astrym 是一款基于 Stellar 的实验性自托管钱包。探索可用的测试版本，并了解当前开发进展。",
    hero_status: "正在积极开发",
    hero_open: "打开 Astrym 网页钱包",
    hero_try: "体验各版本 ↘",
    hero_code: "查看源代码 ↗",
    try_kicker: "01 · 体验 ASTRYM",
    try_title: "选择你的体验方式",
    try_lede: "我们提供三种体验方式。网页钱包与 PWA 使用实验性预览版本；浏览器扩展需要从代码仓库本地构建。",
    web_title: "Astrym 网页钱包",
    web_body: "在浏览器标签页中打开完整的钱包应用，无需安装浏览器扩展。",
    web_cta: "体验网页钱包 ↗",
    web_note: "实验性预览 · Stellar 测试网",
    extension_title: "浏览器扩展",
    extension_body: "为 Chrome 或 Chromium 准备 MV3 扩展。下载源代码、安装依赖并在本地构建。",
    extension_step1: "下载或克隆代码仓库。",
    extension_step2: "运行 <code>pnpm install</code>。",
    extension_step3: "运行 <code>pnpm --filter @solanym/extension build</code>。",
    extension_step4: "启用开发者模式，在 <code>chrome://extensions</code> 中加载 <code>packages/extension/dist</code>。",
    extension_cta: "源代码与使用说明 ↗",
    extension_note: "目前尚未在 Chrome 网上应用店公开发布。",
    android_title: "Android · PWA",
    android_body: "在 Android 版 Chrome 中打开网页钱包并将其添加到主屏幕。它通过 PWA 安装，并非原生 APK。",
    android_step1: "在手机上打开网页钱包。",
    android_step2: "打开 Chrome 的 ⋮ 菜单。",
    android_step3: "选择“安装应用”或“添加到主屏幕”。",
    android_cta: "打开 Android PWA ↗",
    android_note: "实验性预览 · 需要兼容的浏览器。",
    hero_install: "安装 PWA（Android / iOS）",
    try_warning: "重要提示：请仅使用一次性的 Stellar 测试网钱包。切勿输入持有真实资金的助记词。这些版本属于实验性软件，尚未通过生产环境认证。",
    status_kicker: "02 · 真实开发状态",
    status_title: "研究、实现与验证",
    stellar_title: "Stellar 优先",
    stellar_body: "当前架构以 Stellar 为核心，在测试网上开展受控开发。",
    privacy_title: "网络隐私",
    privacy_body: "隐私传输集成正在单独验证，并不代表可保证匿名性或提供全面流量保护。",
    payments_title: "隐私支付",
    payments_body: "运行时、密码学构建产物和端到端流程仍需通过可复现验证，之后才能宣布可用。",
    status_disclaimer: "Astrym 仍为实验性软件。本页面仅供参考，不索取密钥，也不支持发起交易。请勿使用真实资金。",
    footer_note: "实验性软件 · 仅限 Stellar 测试网",
    footer_wallet: "打开网页钱包",
    install_title: "在 Android / iOS 上安装",
    install_body: "打开浏览器菜单 ⋮ → 添加到主屏幕 / 安装应用",
    install_close: "知道了",
  },
};

export function resolveInitialLanguage(saved: string | null, navigatorLanguage: string, explicit?: Language): Language {
  if (explicit) return explicit;
  if (saved === 'es' || saved === 'en' || saved === 'zh') return saved;
  const primary = navigatorLanguage.trim().toLowerCase().split(/[-_]/)[0];
  return primary === 'es' || primary === 'zh' ? primary : 'en';
}

export function languageFromPath(pathname: string): Language | undefined {
  const match = pathname.match(/\/(en|es|zh)\.html$/);
  const language = match?.[1];
  return language === 'en' || language === 'es' || language === 'zh' ? language : undefined;
}

export const SITE_ORIGIN = 'https://astrym-wallet.vercel.app';

export function pageMeta(language: Language): { title: string; description: string; locale: string; imageAlt: string } {
  switch (language) {
    case 'es':
      return {
        title: 'Astrym — Stellar · Privacidad',
        description: 'Astrym es una wallet experimental de autocustodia en Stellar, centrada en la privacidad. Explora la webapp, la extensión y Android en Testnet.',
        locale: 'es_ES',
        imageAlt: 'Vista previa del sitio web de Astrym y su logotipo verde y dorado.',
      };
    case 'zh':
      return {
        title: 'Astrym — Stellar · 隐私',
        description: 'Astrym 是一款注重隐私的 Stellar 实验性自托管钱包。欢迎在测试网上体验网页钱包、浏览器扩展和 Android 版本。',
        locale: 'zh_CN',
        imageAlt: 'Astrym 网站预览及其绿色和金色标志。',
      };
    case 'en':
      return {
        title: 'Astrym — Stellar · Privacy',
        description: 'Astrym is an experimental, privacy-focused self-custody wallet on Stellar. Explore the webapp, browser extension and Android on Testnet.',
        locale: 'en_US',
        imageAlt: 'Preview of the Astrym website and its green and gold logo.',
      };
  }
}

export function applyLanguage(language: Language): void {
  const dictionary = translations[language];
  document.documentElement.lang = language;
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((element) => {
    const key = element.dataset['i18n'];
    const value = key ? dictionary[key] : undefined;
    if (value === undefined) return;
    if (key && HTML_KEYS.has(key)) element.innerHTML = value;
    else element.textContent = value;
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-aria]').forEach((element) => {
    const key = element.dataset['i18nAria'];
    const value = key ? dictionary[key] : undefined;
    if (value !== undefined) element.setAttribute('aria-label', value);
  });
  const meta = pageMeta(language);
  const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (description) description.content = meta.description;
  document.title = meta.title;
  const socialFields = {
    'og:title': meta.title,
    'og:description': meta.description,
    'og:locale': meta.locale,
    'og:image:alt': meta.imageAlt,
    'twitter:title': meta.title,
    'twitter:description': meta.description,
    'twitter:image:alt': meta.imageAlt,
  };
  for (const [key, value] of Object.entries(socialFields)) {
    const tag = document.querySelector<HTMLMetaElement>(`meta[property="${key}"], meta[name="${key}"]`);
    if (tag) tag.content = value;
  }
  document.querySelectorAll<HTMLMetaElement>('meta[property="og:locale:alternate"]').forEach((tag, index) => {
    const alternates = ['en_US', 'es_ES', 'zh_CN'].filter((locale) => locale !== meta.locale);
    const alternate = alternates[index];
    if (alternate) tag.content = alternate;
  });
  document.querySelectorAll<HTMLButtonElement>('[data-language]').forEach((button) => {
    const active = button.dataset['language'] === language;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  try {
    localStorage.setItem('astrym-site-language', language);
  } catch {
    /* Storage may be unavailable. */
  }
}

function readSavedLanguage(): string | null {
  try {
    return localStorage.getItem('astrym-site-language');
  } catch {
    return null;
  }
}

let wired = false;

export function initSiteLanguage(): void {
  const navigatorLanguage = typeof navigator === 'undefined' ? 'en' : navigator.language;
  const pathname = typeof window === 'undefined' ? '' : window.location.pathname;
  applyLanguage(resolveInitialLanguage(readSavedLanguage(), navigatorLanguage || 'en', languageFromPath(pathname)));
  if (wired) return;
  wired = true;
  document.querySelectorAll<HTMLButtonElement>('[data-language]').forEach((button) => {
    button.addEventListener('click', () => {
      const language = button.dataset['language'];
      if (language === 'es' || language === 'en' || language === 'zh') {
        applyLanguage(language);
        // Keep manually shared URLs language-specific on the public landing.
        if (typeof window !== 'undefined' && window.location.origin === SITE_ORIGIN) {
          window.history.replaceState(null, '', `/${language}.html${window.location.search}${window.location.hash}`);
        }
      }
    });
  });
  const toggle = document.querySelector<HTMLButtonElement>('[data-nav-toggle]');
  const nav = document.getElementById('site-nav');
  toggle?.addEventListener('click', () => {
    const open = nav?.classList.toggle('is-open') ?? false;
    toggle.setAttribute('aria-expanded', String(open));
  });
  nav?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      nav.classList.remove('is-open');
      toggle?.setAttribute('aria-expanded', 'false');
    });
  });
}

if (typeof document !== 'undefined') initSiteLanguage();
