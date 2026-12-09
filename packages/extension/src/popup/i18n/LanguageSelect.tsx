import { isWalletLocale, type WalletLocale } from './locale.js';
import { useI18n } from './useI18n.js';

const OPTIONS: ReadonlyArray<{ value: WalletLocale; label: string }> = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'zh-CN', label: '简体中文' },
];

export function LanguageSelect() {
  const { locale, setLocale, t } = useI18n();
  return (
    <label className="language-select">
      <span className="language-select__label">{t('Language')}</span>
      <select
        className="language-select__control"
        data-testid="wallet-language"
        aria-label={t('Language')}
        value={locale}
        onChange={(event) => {
          const next = event.target.value;
          if (isWalletLocale(next)) void setLocale(next);
        }}
      >
        {OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
