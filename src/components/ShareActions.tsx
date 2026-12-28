import { useState } from 'react';
import { Check, Link2, MessageCircle } from 'lucide-react';
import { buildWhatsAppUrl, getShareUrl } from '../lib/galleryService';

interface ShareActionsProps {
  path: string;
  shareText: string;
  variant?: 'default' | 'subtle';
  label?: string;
}

export function ShareActions({
  path,
  shareText,
  variant = 'default',
  label = 'Copy link',
}: ShareActionsProps) {
  const [copied, setCopied] = useState(false);
  const url = getShareUrl(path);
  const whatsappUrl = buildWhatsAppUrl(shareText, url);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Fallback for restricted clipboard contexts
      const input = document.createElement('textarea');
      input.value = url;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  if (variant === 'subtle') {
    return (
      <div className="flex items-center gap-4 text-sm text-[#655d54]">
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 hover:text-[#26221e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-4 h-4 text-[#5e4b3a]" aria-hidden="true" />
              <span>Link copied</span>
            </>
          ) : (
            <>
              <Link2 className="w-4 h-4" aria-hidden="true" />
              <span>{label}</span>
            </>
          )}
        </button>
        <span className="text-[#c9bfb2]" aria-hidden="true">·</span>
        <a
          href={whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 hover:text-[#26221e] transition-colors whitespace-nowrap shrink-0"
        >
          <MessageCircle className="w-4 h-4" aria-hidden="true" />
          <span>WhatsApp</span>
        </a>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        {copied ? (
          <>
            <Check className="w-4 h-4 text-[#5e4b3a]" aria-hidden="true" />
            <span>Link copied</span>
          </>
        ) : (
          <>
            <Link2 className="w-4 h-4" aria-hidden="true" />
            <span>{label}</span>
          </>
        )}
      </button>
      <a
        href={whatsappUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors whitespace-nowrap shrink-0"
      >
        <MessageCircle className="w-4 h-4" aria-hidden="true" />
        <span>Share on WhatsApp</span>
      </a>
    </div>
  );
}
