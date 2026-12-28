import { SafeImage } from './SafeImage';
import type { Album } from '../types/gallery';

interface AlbumCardProps {
  album: Album;
  onOpen: (albumId: string) => void;
}

export function AlbumCard({ album, onOpen }: AlbumCardProps) {
  const countLabel = album.photoCount === 1 ? '1 memory' : `${album.photoCount} memories`;
  const imageSrc = album.coverThumbUrl || album.coverUrl;

  return (
    <article className="group">
      <button
        type="button"
        onClick={() => onOpen(album.id)}
        className="w-full text-left cursor-pointer focus-visible:rounded-2xl"
      >
        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-[#efe9df] transition-transform duration-300 group-hover:-translate-y-0.5">
          <SafeImage
            src={imageSrc}
            alt={album.title}
            fallbackLabel={album.title}
            className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-105"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
        </div>

        <div className="pt-3.5 space-y-1">
          <div className="flex items-center gap-2 text-xs text-[#887f74] tabular-nums">
            <span>{album.category}</span>
            <span aria-hidden="true">·</span>
            <span>{countLabel}</span>
          </div>
          <h3 className="font-serif-display text-2xl font-medium text-[#26221e] leading-tight group-hover:text-[#5e4b3a] transition-colors">
            {album.title}
          </h3>
          {album.description ? (
            <p className="text-sm text-[#655d54] line-clamp-2 leading-relaxed pt-0.5">
              {album.description}
            </p>
          ) : null}
        </div>
      </button>
    </article>
  );
}
