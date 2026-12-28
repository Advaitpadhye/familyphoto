import { useEffect, useMemo, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  fallbackLabel?: string;
  onLoad?: () => void;
}

function buildFallbackCandidates(src: string): string[] {
  if (!src) return [];
  const candidates = [src];

  // If Google Drive lh3 URL fails (propagation delay / burst throttle), fall back to official Drive thumbnail endpoint
  const lh3Match = src.match(/^https:\/\/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)(?:=([^?#]+))?/);
  if (lh3Match) {
    const fileId = lh3Match[1];
    const sizeParam = lh3Match[2] || '';
    const thumbSize = sizeParam === 's0' ? 'w2048' : 'w1000';
    candidates.push(`https://drive.google.com/thumbnail?id=${fileId}&sz=${thumbSize}`);
  } else {
    const driveThumbMatch = src.match(/^https:\/\/drive\.google\.com\/thumbnail\?.*id=([a-zA-Z0-9_-]+)/);
    if (driveThumbMatch) {
      const fileId = driveThumbMatch[1];
      candidates.push(`https://lh3.googleusercontent.com/d/${fileId}=w1000`);
    }
  }

  return candidates;
}

export function SafeImage({
  src,
  alt,
  className = '',
  loading = 'lazy',
  fallbackLabel,
  onLoad,
}: SafeImageProps) {
  const candidates = useMemo(() => buildFallbackCandidates(src), [src]);
  const [attemptIndex, setAttemptIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setAttemptIndex(0);
    setLoaded(false);
    setFailed(false);
  }, [src]);

  const activeSrc = candidates[attemptIndex] || '';

  if (!activeSrc || failed) {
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
        src={activeSrc}
        alt={alt}
        loading={loading}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => {
          setLoaded(true);
          onLoad?.();
        }}
        onError={() => {
          if (attemptIndex + 1 < candidates.length) {
            setLoaded(false);
            setAttemptIndex((idx) => idx + 1);
          } else {
            setFailed(true);
          }
        }}
        className={`${className} transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
