export const ALBUM_CATEGORIES = [
  'Family Events',
  'Weddings',
  'Birthdays',
  'Festivals',
  'Family Trips',
  'Childhood Memories',
  'Special Moments',
  'Other Memories',
] as const;

export type AlbumCategory = (typeof ALBUM_CATEGORIES)[number];

export type Visibility = 'public' | 'hidden';
export type MediaType = 'photo' | 'video';

// Validation constants synchronized verbatim with firebase-blueprint.json
export const FIELD_LIMITS = {
  familyName: 80,
  heroHeading: 120,
  heroSubtitle: 240,
  welcomeMessage: 600,
  aboutTitle: 120,
  aboutStory: 4000,
  albumTitle: 100,
  albumDescription: 600,
  mediaTitle: 120,
  mediaCaption: 800,
  takenDate: 40,
  url: 1200,
  storagePath: 500,
  maxFileBytes: 250 * 1024 * 1024, // 250 MB per Storage rule
} as const;

export const DEFAULT_HERO_COVER = '/src/assets/images/hero_heirloom_cover_1798475875234.jpg';

export interface SiteSettings {
  familyName: string;
  heroHeading: string;
  heroSubtitle: string;
  welcomeMessage: string;
  aboutTitle: string;
  aboutStory: string;
  coverPhotoUrl: string;
  coverStoragePath: string;
  updatedAt?: Date | null;
  updatedBy?: string;
}

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  familyName: 'Our Family Memories',
  heroHeading: 'Every Picture Tells Our Story',
  heroSubtitle: 'A collection of moments, memories and people we love.',
  welcomeMessage:
    'Welcome to our shared family archive. Every gathering, milestone, quiet afternoon, and celebration lives here so anyone in the family can revisit them anytime — no account required.',
  aboutTitle: 'About Our Family',
  aboutStory:
    'This gallery is our living heirloom — a quiet home on the web where photographs and short films from birthdays, festivals, weddings, family trips, and everyday moments stay gathered in one place. Whenever you want to relive a favorite day or share an album with relatives near and far, simply open this link.',
  coverPhotoUrl: '',
  coverStoragePath: '',
};

export interface Album {
  id: string;
  title: string;
  description: string;
  category: AlbumCategory;
  coverUrl: string;
  coverThumbUrl: string;
  coverStoragePath: string;
  photoCount: number;
  featured: boolean;
  visibility: Visibility;
  createdBy: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface MediaItem {
  id: string;
  albumId: string;
  albumTitle: string;
  category: AlbumCategory;
  type: MediaType;
  title: string;
  caption: string;
  takenDate: string;
  url: string;
  thumbUrl: string;
  storagePath: string;
  thumbStoragePath: string;
  contentType: string;
  sizeBytes: number;
  width: number;
  height: number;
  visibility: Visibility;
  uploadedBy: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface AdminUser {
  uid: string;
  email: string;
  displayName: string;
  createdAt: Date | null;
}
