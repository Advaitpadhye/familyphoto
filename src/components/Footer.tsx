import { ShareActions } from './ShareActions';

interface FooterProps {
  familyName: string;
  onNavigate: (to: string) => void;
}

export function Footer({ familyName, onNavigate }: FooterProps) {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-[#e4ddd2] bg-[#f2ede5]/60 mt-20">
      <div className="max-w-[1280px] mx-auto px-5 sm:px-8 py-14">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-10 pb-10 border-b border-[#e4ddd2]">
          <div className="max-w-sm space-y-3">
            <h2 className="font-serif-display text-2xl font-medium text-[#26221e]">
              {familyName}
            </h2>
            <p className="text-sm leading-relaxed text-[#655d54]">
              A collection of moments, memories and people we love. Open anytime — no account required.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-10 sm:gap-16 text-sm">
            <div className="space-y-3">
              <p className="font-medium text-[#26221e]">Explore</p>
              <nav className="flex flex-col gap-2.5 text-[#655d54]" aria-label="Footer">
                {[
                  { label: 'Home', to: '/' },
                  { label: 'Albums', to: '/albums' },
                  { label: 'Recent Photos', to: '/recent' },
                  { label: 'About Our Family', to: '/about' },
                ].map((link) => (
                  <a
                    key={link.to}
                    href={link.to}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate(link.to);
                    }}
                    className="hover:text-[#26221e] transition-colors whitespace-nowrap"
                  >
                    {link.label}
                  </a>
                ))}
              </nav>
            </div>

            <div className="space-y-3">
              <p className="font-medium text-[#26221e]">Share with Family</p>
              <p className="text-[#655d54] max-w-[220px] leading-relaxed">
                Send this permanent link to relatives so everyone can view new photos.
              </p>
              <ShareActions
                path="/"
                shareText={`Visit ${familyName} to see our latest family photos and albums:`}
                variant="subtle"
                label="Copy gallery link"
              />
            </div>
          </div>
        </div>

        <div className="pt-6 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#887f74]">
          <p>&copy; {year} {familyName}. Kept for our family.</p>
          <p>Made to preserve our shared stories.</p>
        </div>
      </div>
    </footer>
  );
}
