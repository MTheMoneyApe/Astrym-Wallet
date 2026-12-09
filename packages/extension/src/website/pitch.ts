const TOTAL = 10;

function readSlides(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slide]'));
}

function clampIndex(index: number): number {
  if (index < 1) return 1;
  if (index > TOTAL) return TOTAL;
  return index;
}

function parseHash(): number {
  const raw = window.location.hash.replace(/^#/, '');
  const match = raw.match(/^(\d{1,2})$/);
  if (!match) return 1;
  return clampIndex(Number(match[1]));
}

function setSlide(index: number): void {
  const next = clampIndex(index);
  const slides = readSlides();
  slides.forEach((slide) => {
    const id = Number(slide.dataset['slide']);
    const active = id === next;
    slide.classList.toggle('is-active', active);
    slide.hidden = !active;
  });

  const counter = document.querySelector<HTMLElement>('[data-pitch-counter]');
  if (counter) counter.textContent = `${next} / ${TOTAL}`;

  const prev = document.querySelector<HTMLButtonElement>('[data-pitch-prev]');
  const nextBtn = document.querySelector<HTMLButtonElement>('[data-pitch-next]');
  if (prev) prev.disabled = next <= 1;
  if (nextBtn) nextBtn.disabled = next >= TOTAL;

  if (window.location.hash !== `#${next}`) {
    history.replaceState(null, '', `#${next}`);
  }
}

function currentIndex(): number {
  const active = document.querySelector<HTMLElement>('.slide.is-active');
  const id = Number(active?.dataset['slide'] ?? '1');
  return clampIndex(Number.isFinite(id) ? id : 1);
}

function go(delta: number): void {
  setSlide(currentIndex() + delta);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return;
  }

  switch (event.key) {
    case 'ArrowRight':
    case 'PageDown':
    case ' ':
      event.preventDefault();
      go(1);
      break;
    case 'ArrowLeft':
    case 'PageUp':
      event.preventDefault();
      go(-1);
      break;
    case 'Home':
      event.preventDefault();
      setSlide(1);
      break;
    case 'End':
      event.preventDefault();
      setSlide(TOTAL);
      break;
    case 'p':
    case 'P':
      event.preventDefault();
      window.print();
      break;
    default:
      break;
  }
}

function boot(): void {
  document.documentElement.lang = 'es';
  setSlide(parseHash());

  document.querySelector('[data-pitch-prev]')?.addEventListener('click', () => go(-1));
  document.querySelector('[data-pitch-next]')?.addEventListener('click', () => go(1));
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('hashchange', () => setSlide(parseHash()));
}

boot();
