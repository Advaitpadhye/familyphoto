// Payload-first security rule verification matrix (run against Firestore emulator when @firebase/rules-unit-testing is installed).
export const DIRTY_DOZEN_EXPECTATIONS = [
  { id: 1, label: 'Anonymous album create', operation: 'create', path: 'albums/evil', expected: 'PERMISSION_DENIED' },
  { id: 2, label: 'Non-admin media create', operation: 'create', path: 'media/evil', expected: 'PERMISSION_DENIED' },
  { id: 3, label: 'Non-admin settings update', operation: 'update', path: 'settings/site', expected: 'PERMISSION_DENIED' },
  { id: 4, label: 'Unverified email spoof admin write', operation: 'create', path: 'albums/spoof', expected: 'PERMISSION_DENIED' },
  { id: 5, label: 'Non-admin read admins PII', operation: 'list', path: 'admins', expected: 'PERMISSION_DENIED' },
  { id: 6, label: 'Public get hidden album', operation: 'get', path: 'albums/hidden_album', expected: 'PERMISSION_DENIED' },
  { id: 7, label: 'Public get hidden media', operation: 'get', path: 'media/hidden_photo', expected: 'PERMISSION_DENIED' },
  { id: 8, label: 'Admin shadow field on album create', operation: 'create', path: 'albums/shadow', expected: 'PERMISSION_DENIED' },
  { id: 9, label: 'Admin orphan media without album', operation: 'create', path: 'media/orphan', expected: 'PERMISSION_DENIED' },
  { id: 10, label: 'Admin javascript: URL on media', operation: 'create', path: 'media/xss', expected: 'PERMISSION_DENIED' },
  { id: 11, label: 'Admin poisoned document ID', operation: 'create', path: 'albums/' + 'a'.repeat(200), expected: 'PERMISSION_DENIED' },
  { id: 12, label: 'Admin mutated immutable createdAt/uploadedBy', operation: 'update', path: 'media/valid_photo', expected: 'PERMISSION_DENIED' },
] as const;
