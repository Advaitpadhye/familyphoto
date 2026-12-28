# Security Specification — Our Family Memories

## 1. Data Invariants
1. **Read-Only Public Gallery**: Unauthenticated family visitors may only read `settings/site`, `albums` where `visibility == 'public'`, and `media` where `visibility == 'public'`. Visitors can never read `hidden` items, `admins`, or write to any collection.
2. **Strict Admin Gate**: Only verified Google-authenticated administrators (`request.auth.token.email_verified == true` and either matching the bootstrapped admin email `advaitpadhye9@gmail.com` or having a document at `/admins/{uid}`) may create, update, or delete gallery settings, albums, or media.
3. **PII Isolation**: `/admins/{adminUid}` stores email addresses and is strictly denied to public visitors and non-admin signed-in users.
4. **Parent Integrity**: Every `media` document must reference an existing `/albums/{albumId}` on creation (`exists()`).
5. **Immutable Provenance & Timestamps**: `createdAt`, `createdBy` / `uploadedBy` are immutable on update; `createdAt` and `updatedAt` must strictly equal `request.time`.
6. **Zero Shadow Fields / Type Safety**: Every create checks `hasAll` + `hasOnly`, every update validates `isValid[Entity](incoming())` and `affectedKeys().hasOnly(...)`, and every string enforces `.size()` bounds plus `https://` URL patterns.

## 2. The "Dirty Dozen" Payloads (All Must Return `PERMISSION_DENIED`)
1. Anonymous visitor creates a document in `/albums/evil` with `visibility: "public"`.
2. Signed-in non-admin user creates a document in `/media/evil`.
3. Signed-in non-admin user updates `/settings/site` hero heading.
4. Unverified admin email spoof (`email: "advaitpadhye9@gmail.com"`, `email_verified: false`) writes to `/albums/spoof`.
5. Non-admin reads `/admins/someAdminUid` or lists `/admins`.
6. Anonymous visitor lists `/albums` without filtering `visibility == "public"` (or attempts to `get` a `hidden` album).
7. Anonymous visitor attempts to `get` a `hidden` media document.
8. Admin creates an album with a shadow field `isSuperAdmin: true`.
9. Admin creates a media item referencing a non-existent `albumId: "does_not_exist"`.
10. Admin creates a media item with `url: "javascript:alert(1)"` (fails `https://` regex).
11. Admin creates a document with a poisoned 500-char document ID or invalid characters (`../bad`).
12. Admin updates a media item attempting to mutate `createdAt` or `uploadedBy` or pass a forged client timestamp.
