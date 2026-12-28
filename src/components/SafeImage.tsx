import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  fallbackLabel?: string;
  onLoad?: () => void;
}

export function SafeImage({
  src,
  alt,
  className = '',
  loading = 'lazy',
  fallbackLabel,
  onLoad,
}: SafeImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#f2ede5] to-[#e6dfd4] text-[#887f74] p-6 text-center ${className}`}
        role="img"
        aria-label={alt}
      >
        <ImageIcon className="w-6 h-6 stroke-[1.5]" aria-hidden="true" />
        {fallbackLabel ? (
          <span className="font-serif-display text-lg text-[#5e4b3a] line-clamp-2">
            {fallbackLabel}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#efe9df]">
      {!loaded && <div className="absolute inset-0 skeleton-warm" aria-hidden="true" />}
      <img
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => {
          setLoaded(true);
          onLoad?.();
        }}
        onError={() => setFailed(true)}
        className={`${className} transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
