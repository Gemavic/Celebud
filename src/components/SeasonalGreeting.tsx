import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

// Season's greetings ribbon: a festive strip fixed to the bottom of the
// screen whose message scrolls from right to left. It shows only during the
// holiday window below, can be closed (remembered on this device), and holds
// still for readers who have asked their device to reduce motion.
//
// To reuse next year, change SHOW_FROM / SHOW_UNTIL and the year in YEAR.

const SHOW_FROM = new Date(2026, 11, 15); // 15 Dec 2026, local time
const SHOW_UNTIL = new Date(2027, 0, 8); // up to the end of 7 Jan 2027
const YEAR = 2027;
const DISMISS_KEY = `celebud-greeting-closed-${YEAR}`;
const DISMISS_KEY_NY = `celebud-newyear-closed-${YEAR}`;

function Tree({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 40" className={className} aria-hidden="true">
      <polygon points="16,1 17.6,5 22,5 18.5,7.6 19.8,12 16,9.4 12.2,12 13.5,7.6 10,5 14.4,5" fill="#facc15" />
      <polygon points="16,8 25,19 7,19" fill="#16a34a" />
      <polygon points="16,13 28,27 4,27" fill="#15803d" />
      <polygon points="16,19 31,35 1,35" fill="#166534" />
      <rect x="13.5" y="35" width="5" height="5" rx="1" fill="#92400e" />
      <circle cx="13" cy="17" r="1.4" fill="#ef4444" />
      <circle cx="19.5" cy="23" r="1.4" fill="#facc15" />
      <circle cx="11" cy="29" r="1.5" fill="#60a5fa" />
      <circle cx="21" cy="31" r="1.5" fill="#ef4444" />
      <circle cx="16" cy="26" r="1.3" fill="#fde68a" />
    </svg>
  );
}

// From 1 January the ribbon switches to a New Year message by itself.
const NEW_YEAR = new Date(YEAR, 0, 1);

function Message({ newYear }: { newYear: boolean }) {
  return (
    <div className="flex items-center gap-5 pr-5 shrink-0" style={{ paddingLeft: '100vw' }} aria-hidden="true">
      <img src="/logo-badge.png" alt="" className="w-7 h-7 rounded-full bg-white p-0.5 shrink-0" />
      <span className="font-black tracking-tight whitespace-nowrap">
        Celeb<span className="text-yellow-300">UD</span>
      </span>
      {newYear ? <span className="shrink-0 text-lg">🎆</span> : <Tree className="w-6 h-7 shrink-0" />}
      <span className="whitespace-nowrap font-semibold">
        {newYear ? `Happy New Year ${YEAR}!` : `Merry Christmas and a Happy, Prosperous New Year ${YEAR}!`}
      </span>
      <span className="text-yellow-300 shrink-0">✦</span>
      <span className="whitespace-nowrap">
        {newYear
          ? 'To our numerous readers, clients, team and partners: thank you for reading with us. Here is to a prosperous year ahead.'
          : 'To our numerous readers, clients, team and partners: thank you for being with us all year.'}
      </span>
      {newYear ? <span className="shrink-0 text-lg">🥂</span> : <Tree className="w-6 h-7 shrink-0" />}
      <span className="whitespace-nowrap italic text-red-100">
        {newYear ? 'Best wishes for 2027 from all of us at CelebUD' : 'Season’s greetings from all of us at CelebUD'}
      </span>
      <span className="text-yellow-300 shrink-0">{newYear ? '✨' : '❄'}</span>
    </div>
  );
}

export function SeasonalGreeting() {
  const newYear = new Date() >= NEW_YEAR;
  // Closing the Christmas message does not hide the New Year one.
  const key = newYear ? DISMISS_KEY_NY : DISMISS_KEY;
  const [open, setOpen] = useState(() => {
    const now = new Date();
    if (now < SHOW_FROM || now >= SHOW_UNTIL) return false;
    try {
      return localStorage.getItem(key) !== '1';
    } catch {
      return true;
    }
  });

  // Keep the footer clear of the ribbon while it is showing.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.paddingBottom;
    document.body.style.paddingBottom = '44px';
    return () => {
      document.body.style.paddingBottom = prev;
    };
  }, [open]);

  if (!open) return null;

  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* private mode: closes for this visit only */
    }
  };

  return (
    <div
      role="region"
      aria-label={newYear ? 'New Year greetings' : "Season's greetings"}
      className="seasonal-greeting fixed bottom-0 left-0 right-0 z-40 h-11 text-white text-sm shadow-[0_-2px_12px_rgba(0,0,0,0.25)] flex items-center overflow-hidden"
    >
      <p className="sr-only">
        {newYear ? `Happy New Year ${YEAR}` : `Merry Christmas and a happy, prosperous New Year ${YEAR}`} to all our readers,
        clients, team and partners, from everyone at CelebUD.
      </p>
      <div className="seasonal-greeting__viewport flex-1 overflow-hidden h-full flex items-center">
        <div className="seasonal-greeting__track flex items-center">
          <Message newYear={newYear} />
          <Message newYear={newYear} />
        </div>
      </div>
      <button
        type="button"
        onClick={close}
        aria-label="Close season's greetings"
        className="relative z-10 h-full px-3 bg-red-900/70 hover:bg-red-950 flex items-center"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

export default SeasonalGreeting;
