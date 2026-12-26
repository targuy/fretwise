import { useEffect, useRef, useState } from 'react';
import type { Locale } from './domain';
import { LANGUAGES, t } from './i18n';

export function LanguageFlag({ language }: { language: Locale }) {
  return <svg className="language-flag" viewBox="0 0 30 20" aria-hidden="true" focusable="false">
    {language === 'fr' && <><path fill="#fff" d="M0 0h30v20H0z"/><path fill="#244e9c" d="M0 0h10v20H0z"/><path fill="#db434c" d="M20 0h10v20H20z"/></>}
    {language === 'en' && <><path fill="#254681" d="M0 0h30v20H0z"/><path stroke="#fff" strokeWidth="5" d="m0 0 30 20M30 0 0 20"/><path stroke="#ce3544" strokeWidth="2" d="m0 0 30 20M30 0 0 20"/><path stroke="#fff" strokeWidth="7" d="M15 0v20M0 10h30"/><path stroke="#ce3544" strokeWidth="4" d="M15 0v20M0 10h30"/></>}
    {language === 'zh' && <><path fill="#ce3434" d="M0 0h30v20H0z"/><path fill="#ffdf55" d="m7 3 1.1 3.3h3.5L8.8 8.4l1 3.3L7 9.6l-2.8 2.1 1-3.3L2.4 6.3h3.5z"/>{[[13,3],[16,6],[16,10],[13,13]].map(([x,y]) => <circle key={y} cx={x} cy={y} r="1" fill="#ffdf55"/>)}</>}
    {language === 'ja' && <><path fill="#fff" d="M0 0h30v20H0z"/><circle cx="15" cy="10" r="6" fill="#c9314b"/></>}
    {language === 'es' && <><path fill="#b72939" d="M0 0h30v20H0z"/><path fill="#f6cf52" d="M0 5h30v10H0z"/><path fill="#b72939" d="M7 8h4v5H7z"/></>}
    {language === 'pt' && <><path fill="#cc3941" d="M0 0h30v20H0z"/><path fill="#287047" d="M0 0h12v20H0z"/><circle cx="12" cy="10" r="4" fill="#f0cb55"/><path fill="#fff" stroke="#c4403f" d="M10 7h4v4l-2 2-2-2z"/></>}
    {language === 'de' && <><path fill="#242424" d="M0 0h30v20H0z"/><path fill="#cc3a40" d="M0 6.7h30v6.7H0z"/><path fill="#ebc350" d="M0 13.3h30V20H0z"/></>}
  </svg>;
}

export function LanguageMenu({ locale, onChange, disabled = false }: { locale: Locale; onChange: (locale: Locale) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const current = LANGUAGES.find(language => language.code === locale)!;
  useEffect(() => {
    if (!open) return;
    container.current?.querySelector<HTMLButtonElement>('[role=option][aria-selected=true]')?.focus();
    const close = (event: MouseEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); container.current?.querySelector<HTMLButtonElement>('.language-trigger')?.focus(); } };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  return <div className="language-menu" ref={container} onKeyDown={event => {
    if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(container.current?.querySelectorAll<HTMLButtonElement>('[role=option]') ?? []);
    const currentIndex = items.findIndex(item => item === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }}>
    <button className="language-trigger" type="button" disabled={disabled} aria-label={t(locale, 'Langue de l’application')} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}><LanguageFlag language={locale}/><span>{current.nativeName}</span><span aria-hidden="true">⌄</span></button>
    {open && <div className="language-options" role="listbox" aria-label={t(locale, 'Choisir la langue')}>{LANGUAGES.map(language => <button key={language.code} type="button" role="option" data-language={language.code} aria-selected={locale === language.code} onClick={() => { setOpen(false); onChange(language.code); }}><LanguageFlag language={language.code}/><span lang={language.code}>{language.nativeName}</span>{locale === language.code && <span className="language-selected" aria-hidden="true">✓</span>}</button>)}</div>}
  </div>;
}
