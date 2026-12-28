import { useState } from 'react';
import { Check, Menu, Share2, X } from 'lucide-react';
import { buildWhatsAppUrl, getShareUrl } from '../lib/galleryService';
import type { RouteMatch } from '../lib/router';

interface HeaderProps {
  familyName: string;
  route: RouteMatch;
  onNavigate: (to: string) => void;
}

const NAV_ITEMS = [
  { label: 'Home', to: '/', view: 'home' },
  { label: 'Albums', to: '/albums', view: 'albums' },
  { label: 'Recent Photos', to: '/recent', view: 'recent' },
  { label: 'About Our Family', to: '/about', view: 'about' },
] as const;

export function Header({ familyName, route, onNavigate }: HeaderProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleLinkClick = (to: string) => {
    setMobileOpen(false);
    onNavigate(to);
  };

  const handleShareClick = async () => {
    const shareUrl = getShareUrl('/');
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: familyName,
          text: `Explore ${familyName} — a collection of moments, memories and people we love.`,
          url: shareUrl,
        });
        return;
      } catch {
        // Fall through to copy link
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Quiet fallback
    }
  };

  const whatsappUrl = buildWhatsAppUrl(`Explore ${familyName}:`, getShareUrl('/'));

  return (
    <header className="sticky top-0 z-40 bg-[#faf8f4]/92 backdrop-blur-md border-b border-[#e4ddd2]">
      <div className="max-w-[1280px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line brand wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            handleLinkClick('/');
          }}
          className="font-serif-display text-2xl font-medium tracking-tight text-[#26221e] whitespace-nowrap shrink-0"
        >
          {familyName}
        </a>

        {/* Zone 2: Clean single-line text navigation */}
        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#655d54]" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const active =
              item.view === route.view ||
              (item.view === 'albums' && route.view === 'album-detail');
            return (
              <a
                key={item.to}
                href={item.to}
                onClick={(e) => {
                  e.preventDefault();
                  handleLinkClick(item.to);
                }}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b ${
                  active
                    ? 'text-[#26221e] border-[#5e4b3a]'
                    : 'border-transparent hover:text-[#26221e] hover:border-[#c9bfb2]'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="hidden md:flex items-center shrink-0">
          <button
            type="button"
            onClick={handleShareClick}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>Link Copied</span>
              </>
            ) : (
              <>
                <Share2 className="w-4 h-4" aria-hidden="true" />
                <span>Share</span>
              </>
            )}
          </button>
        </div>

        {/* Mobile menu button */}
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={mobileOpen}
          className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-lg text-[#26221e] hover:bg-[#f2ede5] transition-colors shrink-0 cursor-pointer"
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {/* Mobile navigation drawer */}
      {mobileOpen && (
        <div className="md:hidden border-t border-[#e4ddd2] bg-[#faf8f4] px-5 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const active =
              item.view === route.view ||
              (item.view === 'albums' && route.view === 'album-detail');
            return (
              <a
                key={item.to}
                href={item.to}
                onClick={(e) => {
                  e.preventDefault();
                  handleLinkClick(item.to);
                }}
                className={`block py-3 text-base border-b border-[#efe9df] last:border-b-0 ${
                  active ? 'font-semibold text-[#26221e]' : 'text-[#655d54]'
                }`}
              >
                {item.label}
              </a>
            );
          })}
          <div className="pt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleShareClick}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-[#26221e] bg-[#f2ede5] rounded-lg whitespace-nowrap"
            >
              {copied ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
              <span>{copied ? 'Link Copied' : 'Copy Link'}</span>
            </button>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 inline-flex items-center justify-center px-4 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] rounded-lg whitespace-nowrap"
            >
              WhatsApp
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
